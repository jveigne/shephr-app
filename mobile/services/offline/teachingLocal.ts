import { newEventClientId } from '@/services/eventQueue';
import { createLocalStore } from '@/services/offline/lotKit';
import { readOwned, removeOwned, writeOwned } from '@/services/offline/ownedStore';
import type { OutboxSummary, SendFailure } from '@/services/offline/outbox';
import type {
  TeachingChapterContent,
  TeachingCourseDetail,
  TeachingMyProgress,
} from '@/services/assemblyApi';
import {
  waitStoreReady,
  discardObject,
  isPendingObject,
  nextStamp,
  resendObject,
  safeTouch,
  type QueuedObject,
} from '@/services/offline/careKit';
import { chapterTitle } from '@/utils/teaching';
import i18n from '@/utils/i18n/i18n';

/**
 * D-HL-26 (JP 07/12, lot OFF-5, contrat 07_12_2026/04 §8.2) — Enseignement hors ligne : ressources de cache
 * (`teaching.courses`, `teaching.course.{id}`, `teaching.chapter.{id}` + index des chapitres gardés) et MAGASIN LOCAL
 * `teaching.local` (position et « J'ai terminé » de chaque chapitre, en file générique `teaching.progress`).
 *
 * <p>Remplace la file AsyncStorage du lot FIN (`shephr.teaching.pending.v1.*`) et ses clés de cache : un refus du serveur
 * n'est plus abandonné en silence, il devient visible dans « Non synchronisé » (fin de l'abandon silencieux, T2). Une
 * panne ou un 401 n'efface toujours rien (règle FIN conservée).
 */

// ─── Ressources de cache ──────────────────────────────────────────────────────────────────────

export const TEACHING_COURSES = 'teaching.courses';
export const TEACHING_CHAPTERS_INDEX = 'teaching.chapters-idx';
export const teachingCourseResource = (id: string) => `teaching.course.${id.toLowerCase()}`;
export const teachingChapterResource = (id: string) => `teaching.chapter.${id.toLowerCase()}`;

/** Fraîcheurs (§8.2). */
export const TEACHING_COURSES_MAX_AGE = 30 * 60_000;
export const TEACHING_COURSE_MAX_AGE = 30 * 60_000;
export const TEACHING_CHAPTER_MAX_AGE = 7 * 24 * 3600_000;

/** D-HL-26 : plafond des chapitres gardés — nombre (LRU) et taille (somme des longueurs JSON). */
export const TEACHING_MAX_CHAPTERS = 300;
export const TEACHING_MAX_BYTES = 20 * 1024 * 1024;

/** Index des chapitres gardés, du plus récemment écrit au plus ancien. */
export interface TeachingChapterIndex {
  entries: { id: string; size: number; at: string }[];
}

function isIndex(v: unknown): v is TeachingChapterIndex {
  return !!v && Array.isArray((v as TeachingChapterIndex).entries);
}

/** Mises à jour de l'index sérialisées (lecture-modification-écriture). */
let indexChain: Promise<unknown> = Promise.resolve();
function serialIndex<T>(task: () => Promise<T>): Promise<T> {
  const run = indexChain.then(task, task);
  indexChain = run.catch(() => undefined);
  return run;
}

export async function readChapterIndex(ownerId: string): Promise<TeachingChapterIndex> {
  const env = await readOwned<TeachingChapterIndex>(ownerId, TEACHING_CHAPTERS_INDEX);
  return env && isIndex(env.value) ? env.value : { entries: [] };
}

/** Taille totale des chapitres gardés. */
export function indexBytes(index: TeachingChapterIndex): number {
  return index.entries.reduce((s, e) => s + (Number.isFinite(e.size) ? e.size : 0), 0);
}

/**
 * Garde un chapitre (écran ou préchargement) et le place en tête de l'index ; au-delà de 300 chapitres, les plus anciens
 * sont oubliés (LRU). Ne lève jamais.
 */
export function saveTeachingChapter(ownerId: string, chapter: TeachingChapterContent): Promise<void> {
  return serialIndex(async () => {
    try {
      const ok = await writeOwned(ownerId, teachingChapterResource(chapter.id), chapter);
      if (!ok) return;
      const size = JSON.stringify(chapter).length;
      const index = await readChapterIndex(ownerId);
      const entries = [
        { id: chapter.id, size, at: new Date().toISOString() },
        ...index.entries.filter((e) => e.id !== chapter.id),
      ];
      const evicted = entries.slice(TEACHING_MAX_CHAPTERS);
      await Promise.all(evicted.map((e) => removeOwned(ownerId, teachingChapterResource(e.id))));
      await writeOwned(ownerId, TEACHING_CHAPTERS_INDEX, { entries: entries.slice(0, TEACHING_MAX_CHAPTERS) });
    } catch {
      // Le hors ligne n'est qu'un confort : jamais une erreur montrée.
    }
  });
}

/** Refus du serveur (chapitre retiré, à venir) : le texte gardé ne doit plus se relire. */
export function forgetTeachingChapter(ownerId: string, chapterId: string): Promise<void> {
  return serialIndex(async () => {
    try {
      await removeOwned(ownerId, teachingChapterResource(chapterId));
      const index = await readChapterIndex(ownerId);
      if (index.entries.some((e) => e.id === chapterId)) {
        await writeOwned(ownerId, TEACHING_CHAPTERS_INDEX, { entries: index.entries.filter((e) => e.id !== chapterId) });
      }
    } catch {
      // voir ci-dessus
    }
  });
}

/**
 * D-HL-35 (JP 08/12, lot OFF-6) — éviction du budget de stockage (niveau 2) : retire les chapitres les plus anciens de
 * l'index (et leur ressource) jusqu'à `bytes` octets, sur la MÊME chaîne que `saveTeachingChapter` /
 * `forgetTeachingChapter`. Taille d'un chapitre = `sizes[ressource]` (poids sur le disque, `ownedResourceSizes`) s'il
 * est fourni, sinon la taille de l'index. Renvoie les octets retirés. Ne lève jamais.
 */
export function evictTeachingChapters(
  ownerId: string,
  bytes: number,
  sizes?: Record<string, number>,
  keepNewerThanMs?: number,
): Promise<number> {
  if (bytes <= 0) return Promise.resolve(0);
  return serialIndex(async () => {
    let freed = 0;
    try {
      const index = await readChapterIndex(ownerId);
      // L'index va du plus récent au plus ancien : on retire par la fin.
      const keep = [...index.entries];
      // D-HL-35 (JP 08/12, étape F) : un chapitre gardé il y a moins de `keepNewerThanMs` (peut-être ouvert à
      // l'écran) n'est pas évincé ; tous ceux qui suivent dans l'index sont plus récents encore.
      const limit = keepNewerThanMs ? Date.now() - keepNewerThanMs : null;
      while (keep.length > 0 && freed < bytes) {
        if (limit != null && Date.parse(keep[keep.length - 1].at) >= limit) break;
        const e = keep.pop()!;
        const r = teachingChapterResource(e.id);
        await removeOwned(ownerId, r);
        freed += sizes?.[r] ?? (Number.isFinite(e.size) ? e.size : 0);
      }
      if (keep.length !== index.entries.length) {
        await writeOwned(ownerId, TEACHING_CHAPTERS_INDEX, { entries: keep });
      }
    } catch {
      // Disque indisponible : l'éviction reprendra au prochain calcul du budget.
    }
    return freed;
  });
}

/**
 * D-HL-36 (JP 08/12) — « Libérer l'espace » : tous les chapitres gardés (index compris, et toute ressource
 * `teaching.chapter.*` hors index). Le parcours, la liste des cours et le magasin `teaching.local` restent. Ne lève
 * jamais.
 */
export function forgetAllTeachingChapters(ownerId: string, resources: readonly string[]): Promise<void> {
  return serialIndex(async () => {
    try {
      const index = await readChapterIndex(ownerId);
      const names = new Set(resources.filter((r) => r.startsWith('teaching.chapter.')));
      index.entries.forEach((e) => names.add(teachingChapterResource(e.id)));
      for (const r of names) await removeOwned(ownerId, r);
      await writeOwned(ownerId, TEACHING_CHAPTERS_INDEX, { entries: [] });
    } catch {
      // voir ci-dessus
    }
  });
}

/** Avancement reçu du serveur (écho de la file) recopié dans le chapitre et le parcours gardés. */
export function writeProgressEcho(
  ownerId: string,
  chapterId: string,
  progress: TeachingMyProgress | null,
): Promise<void> {
  return serialIndex(() => writeProgressEchoNow(ownerId, chapterId, progress)).catch(() => undefined);
}

async function writeProgressEchoNow(
  ownerId: string,
  chapterId: string,
  progress: TeachingMyProgress | null,
): Promise<void> {
  const chapterEnv = await readOwned<TeachingChapterContent>(ownerId, teachingChapterResource(chapterId));
  const chapter = chapterEnv?.value;
  if (chapter && chapter.id === chapterId) {
    await writeOwned(ownerId, teachingChapterResource(chapterId), { ...chapter, progress });
  }
  const courseId = chapter?.moduleId;
  if (!courseId) return;
  const courseEnv = await readOwned<TeachingCourseDetail>(ownerId, teachingCourseResource(courseId));
  const course = courseEnv?.value;
  if (!course || !Array.isArray(course.chapters) || !course.chapters.some((c) => c.id === chapterId)) return;
  const chapters = course.chapters.map((c) => (c.id === chapterId ? { ...c, progress } : c));
  await writeOwned(ownerId, teachingCourseResource(courseId), {
    ...course,
    chapters,
    completedCount: chapters.filter((c) => c.available && c.progress?.completedAt).length,
  });
}

// ─── Magasin local `teaching.local` (§8.2) ────────────────────────────────────────────────────

export interface LocalTeachingProgress extends QueuedObject {
  /** Stable par chapitre tant que l'objet existe. */
  chapterId: string;
  chapterTitle: string;
  /** null = rien à envoyer pour ce champ. */
  position: number | null;
  /** true = `PUT …/complete`, false = `DELETE …/complete`, null = rien à envoyer. */
  complete: boolean | null;
}

export type TeachingLocal = {
  /** Clé : id du chapitre. */
  chapters: Record<string, LocalTeachingProgress>;
};

function isTeachingLocal(v: unknown): v is TeachingLocal {
  const o = v as Partial<TeachingLocal> | null;
  return !!o && typeof o === 'object' && !!o.chapters && typeof o.chapters === 'object';
}

export const teachingStore = createLocalStore<TeachingLocal>('teaching.local', () => ({ chapters: {} }), isTeachingLocal);

export function teachingSummary(o: Pick<LocalTeachingProgress, 'chapterTitle'>): OutboxSummary {
  return { titleKey: 'offline.teaching.kinds.progress', params: { chapter: o.chapterTitle } };
}

/** Libellé figé du résumé de file (RG-HL-49), dans la langue de l'écran au moment de la saisie. */
export function teachingLabel(chapter: { number: number; title: string | null } | null): string {
  if (!chapter) return '';
  return chapterTitle(chapter, (key, options) => String(i18n.t(key, options)));
}

async function recordChange(
  chapterId: string,
  label: string,
  change: { position?: number; complete?: boolean },
): Promise<void> {
  // Revue 07/12 : magasin pas encore chargé → attendre, puis LEVER (l'écran le dit), jamais un « ok » muet.
  if (!(await waitStoreReady(teachingStore))) throw new Error('TEACHING_LOCAL_NOT_READY');
  let saved: LocalTeachingProgress | null = null;
  // D-HL-31 (JP 07/12) : disque plein → annulé, l'écran le dit (RG-HL-52).
  const kept = await teachingStore.commit((value) => {
    const prev = value.chapters[chapterId];
    const next: LocalTeachingProgress = {
      clientId: prev?.clientId ?? newEventClientId(),
      chapterId,
      chapterTitle: label || prev?.chapterTitle || '',
      position: change.position !== undefined ? change.position : (prev?.position ?? null),
      complete: change.complete !== undefined ? change.complete : (prev?.complete ?? null),
      changedAt: nextStamp(prev?.changedAt),
      acceptedChangedAt: prev?.acceptedChangedAt ?? null,
      rejected: null,
    };
    saved = next;
    return { ...value, chapters: { ...value.chapters, [chapterId]: next } };
  });
  const s = saved as LocalTeachingProgress | null;
  if (!kept || !s) throw new Error('TEACHING_LOCAL_NOT_SAVED');
  await safeTouch({ clientId: s.clientId, kind: 'teaching.progress', summary: teachingSummary(s) });
}

/** Position de lecture (index de bloc) : écrite sur le téléphone, puis envoyée par la file (RG-HL-41). */
export function recordTeachingPosition(chapterId: string, label: string, position: number): Promise<void> {
  return recordChange(chapterId, label, { position });
}

/** « J'ai terminé » ou son annulation. */
export function recordTeachingComplete(chapterId: string, label: string, complete: boolean): Promise<void> {
  return recordChange(chapterId, label, { complete });
}

/** Ce qui attend encore pour un chapitre (en file ou refusé), null sinon. */
export function pendingFor(value: TeachingLocal, chapterId: string): LocalTeachingProgress | null {
  return value.chapters[chapterId] ?? null;
}

export function isTeachingPending(o: LocalTeachingProgress | null | undefined): boolean {
  return isPendingObject(o);
}

/** « Renvoyer » (RG-HL-44). */
export async function resendTeachingProgress(clientId: string): Promise<void> {
  const o = Object.values(teachingStore.get().value.chapters).find((c) => c.clientId === clientId);
  if (o) await resendObject(teachingStore, clientId, 'teaching.progress', teachingSummary(o));
}

/** « Retirer » (RG-HL-44). */
export function discardTeachingProgress(clientId: string): Promise<boolean> {
  return discardObject(teachingStore, clientId);
}

export type { SendFailure };

/**
 * Le parcours affiche aussi ce qui attend le réseau : « J'ai terminé » hors ligne ne disparaît pas au retour à la liste
 * (règle FIN conservée, lue désormais sur `teaching.local`).
 */
export function applyPendingToCourse(course: TeachingCourseDetail, local: TeachingLocal): TeachingCourseDetail {
  const chapters = course.chapters.map((c) => {
    const change = local.chapters[c.id]?.complete;
    if (change == null || !c.available) return c;
    const now = new Date().toISOString();
    return {
      ...c,
      progress: {
        position: c.progress?.position ?? 0,
        lastOpenedAt: c.progress?.lastOpenedAt ?? now,
        completedAt: change ? (c.progress?.completedAt ?? now) : null,
      },
    };
  });
  return { ...course, chapters, completedCount: chapters.filter((c) => c.available && c.progress?.completedAt).length };
}

/** Position et fin de lecture recopiées dans le chapitre gardé : une relecture hors ligne reprend au bon bloc. */
export function updateCachedChapterProgress(
  ownerId: string,
  chapterId: string,
  change: { position: number; completed: boolean },
): Promise<void> {
  return serialIndex(() => updateCachedChapterProgressNow(ownerId, chapterId, change)).catch(() => undefined);
}

async function updateCachedChapterProgressNow(
  ownerId: string,
  chapterId: string,
  change: { position: number; completed: boolean },
): Promise<void> {
  const env = await readOwned<TeachingChapterContent>(ownerId, teachingChapterResource(chapterId));
  const cached = env?.value;
  if (!cached || cached.id !== chapterId) return;
  const now = new Date().toISOString();
  await writeOwned(ownerId, teachingChapterResource(chapterId), {
    ...cached,
    progress: {
      position: change.position,
      lastOpenedAt: now,
      completedAt: change.completed ? (cached.progress?.completedAt ?? now) : null,
    },
  });
}
