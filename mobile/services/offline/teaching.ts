import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiClient } from '@/services/apiClient';
import { newEventClientId } from '@/services/eventQueue';
import { isAttachedAccount } from '@/services/authApi';
import {
  isTeachingRefusal,
  type TeachingChapterContent,
  type TeachingCourseDetail,
  type TeachingCourseSummary,
  type TeachingMyProgress,
} from '@/services/assemblyApi';
import {
  isCacheResource,
  listOwnedResources,
  readOwned,
  removeOwned,
  writeOwned,
} from '@/services/offline/ownedStore';
import {
  registerOutboxHandler,
  toSendFailure,
  type OutboxItem,
  type OutboxOutcome,
} from '@/services/offline/outbox';
import { registerDownloadTask } from '@/services/offline/orchestrator';
import { registerOfflineAccountHooks } from '@/services/offline/session';
import { classifyItemError, pinned } from '@/services/offline/lotKit';
import { comfortGeneration, teachingPreloadAllowance } from '@/services/offline/storageBudget';
import {
  acceptSent,
  markRejected,
  nextStamp,
  purgeOldRejected,
  requeueUnsent,
  safeTouch,
  taskAccount,
  watchDismissed,
} from '@/services/offline/careKit';
import {
  TEACHING_CHAPTER_MAX_AGE,
  TEACHING_COURSES,
  TEACHING_MAX_BYTES,
  TEACHING_MAX_CHAPTERS,
  forgetTeachingChapter,
  indexBytes,
  readChapterIndex,
  saveTeachingChapter,
  teachingChapterResource,
  teachingCourseResource,
  teachingLabel,
  teachingStore,
  teachingSummary,
  writeProgressEcho,
  type LocalTeachingProgress,
} from '@/services/offline/teachingLocal';

/**
 * D-HL-26 (JP 07/12, lot OFF-5, contrat 07_12_2026/04 §8.2) — ENREGISTREMENTS hors ligne de l'Enseignement, chargés par
 * effet de bord depuis `components/OfflineSync` (avenant A1, §2.6). Remplace `TeachingProgressSync` et la file
 * AsyncStorage du lot FIN :
 * <ul>
 *   <li>gestionnaire de file `teaching.progress` (rang 500, un chapitre par envoi, jeton épinglé) — un refus du serveur
 *       (`isTeachingRefusal`) devient VISIBLE (« Non synchronisé »), il n'est plus abandonné en silence ;</li>
 *   <li>tâche `teaching.pack` (24 h après un passage complet, reprise toutes les 30 min d'un passage plafonné —
 *       D-HL-32 ; `full: false`) : parcours et TEXTES des chapitres disponibles servis au compte (sa
 *       langue, D-ETU-26 — D-HL-04 « toutes les langues » ne peut s'appliquer, Q15), au plus 40 chapitres par passage,
 *       plafond 300 chapitres / 20 Mo ; JAMAIS de vidéo (ni lien signé `/videos/{id}/play`, ni fichier) ;</li>
 *   <li>crochets de compte : chargement de `teaching.local`, migration des clés du lot FIN (rien de perdu), remise en
 *       file RG-HL-42.</li>
 * </ul>
 */

const TEACHING = '/api/church/assembly/teaching';
/** Chapitres téléchargés au plus par passage (§8.2). */
const CHAPTERS_PER_PASS = 40;

// ─── Gestionnaire de file ─────────────────────────────────────────────────────────────────────

/** Échec d'une étape : refus visible (`isTeachingRefusal`), sinon classement standard D-HL-17. */
function failureOutcome(e: unknown): { action: 'throw' | 'retry' | 'reject'; failure: ReturnType<typeof toSendFailure> } {
  if (isTeachingRefusal(e)) {
    const failure = toSendFailure(e);
    return { action: 'reject', failure: { ...failure, code: failure.code ?? 'RESOURCE_NOT_FOUND' } };
  }
  return classifyItemError(e);
}

async function sendOne(item: OutboxItem, token: string): Promise<OutboxOutcome> {
  // Magasin pas (encore) chargé pour ce compte : l'élément attend, jamais d'abandon.
  // D-HL-30 (JP 07/12) : `ensureLoaded` retente une lecture du disque qui avait échoué (RG-HL-51).
  if (!(await teachingStore.ensureLoaded(item.ownerId))) {
    return { clientId: item.clientId, outcome: 'retry', failure: { status: null, code: null, message: null } };
  }
  const o = Object.values(teachingStore.get().value.chapters).find((c) => c.clientId === item.clientId);
  // Objet retiré entre-temps (« Retirer ») : rien à envoyer (RG-HL-43).
  if (!o) return { clientId: item.clientId, outcome: 'done' };
  const sentChangedAt = o.changedAt;
  const sentPosition = o.position;
  const opts = pinned(token);
  let progress: TeachingMyProgress | null | undefined;

  // 1. Position (idempotente ; une position au-delà du dernier bloc est bornée par le serveur).
  if (sentPosition != null) {
    try {
      const { data } = await apiClient.put<TeachingMyProgress>(
        `${TEACHING}/chapters/${o.chapterId}/progress`,
        { position: sentPosition },
        opts,
      );
      progress = data;
    } catch (e) {
      const { action, failure } = failureOutcome(e);
      if (action === 'throw') throw e;
      if (action === 'reject') await markRejected(teachingStore, item.clientId, failure);
      return { clientId: item.clientId, outcome: action, failure };
    }
  }

  // 2. « J'ai terminé » ou son annulation.
  try {
    if (o.complete === true) {
      const { data } = await apiClient.put<TeachingMyProgress>(`${TEACHING}/chapters/${o.chapterId}/complete`, undefined, opts);
      progress = data;
    } else if (o.complete === false) {
      try {
        await apiClient.delete(`${TEACHING}/chapters/${o.chapterId}/complete`, opts);
      } catch (e) {
        // 404 : rien à annuler — succès (§8.2).
        if ((e as { response?: { status?: number } } | null)?.response?.status !== 404) throw e;
      }
      if (progress) progress = { ...progress, completedAt: null };
      else {
        const cached = await readOwned<TeachingChapterContent>(item.ownerId, teachingChapterResource(o.chapterId));
        const p = cached?.value?.progress;
        progress = p ? { ...p, completedAt: null } : undefined;
      }
    }
  } catch (e) {
    const { action, failure } = failureOutcome(e);
    if (action === 'throw') throw e;
    if (action === 'reject') {
      // §8.2 : la position a été acceptée, « J'ai terminé » refusé — la position n'est plus à envoyer.
      await markRejected(teachingStore, item.clientId, failure, (cur) => {
        const c = cur as LocalTeachingProgress;
        return sentPosition != null && c.position === sentPosition ? { ...c, position: null } : c;
      });
      if (progress) await writeProgressEcho(item.ownerId, o.chapterId, progress);
    }
    return { clientId: item.clientId, outcome: action, failure };
  }

  if (progress !== undefined) await writeProgressEcho(item.ownerId, o.chapterId, progress);
  await acceptSent(teachingStore, item.clientId, sentChangedAt);
  return { clientId: item.clientId, outcome: 'done' };
}

registerOutboxHandler({
  kinds: ['teaching.progress'],
  order: () => 500,
  maxBatch: 1,
  async send(items, token) {
    const out: OutboxOutcome[] = [];
    for (const item of items) out.push(await sendOne(item, token));
    return out;
  },
});

// ─── Tâche `teaching.pack` ────────────────────────────────────────────────────────────────────

async function removeTeachingCaches(ownerId: string, keep?: (name: string) => boolean): Promise<void> {
  const names = await listOwnedResources(ownerId);
  await Promise.all(
    names
      .filter((n) => n.startsWith('teaching.') && isCacheResource(n) && !(keep?.(n) ?? false))
      .map((n) => removeOwned(ownerId, n)),
  );
}

/**
 * D-HL-32 (JP 07/12, revue de fin OFF-5 — T3 / R-T1) : un passage plafonné à 40 chapitres laissait un parcours long
 * à moitié lisible hors ligne jusqu'au lendemain (intervalle de 24 h). La tâche est donc due toutes les 30 min, mais
 * ne refait AUCUNE requête tant que son dernier passage COMPLET (tous les chapitres disponibles servis, dans le
 * plafond) a moins de 24 h ; un passage arrêté par les 40 chapitres n'est pas complet : le suivant (premier plan,
 * retour du réseau…) reprend où il s'est arrêté (RG-HL-53). Aucun changement du socle.
 */
const TEACHING_PACK_STATE = 'teaching.pack-state';
const PACK_FULL_INTERVAL_MS = 24 * 3600_000;

interface TeachingPackState {
  completeAt: string | null;
}

registerDownloadTask({
  id: 'teaching.pack',
  minIntervalMs: 30 * 60_000,
  // §8.2 : le préchargement des textes n'entre pas dans « dernière mise à jour complète ».
  full: false,
  async run(ctx) {
    if (!ctx.force) {
      const state = await readOwned<TeachingPackState>(ctx.ownerId, TEACHING_PACK_STATE);
      const at = state?.value?.completeAt ? Date.parse(state.value.completeAt) : NaN;
      if (!Number.isNaN(at) && Date.now() - at < PACK_FULL_INTERVAL_MS) return;
    }
    const account = await taskAccount(ctx, false);
    if (!isAttachedAccount(account.me)) {
      await removeTeachingCaches(ctx.ownerId);
      return;
    }
    const opts = pinned(ctx.token);

    // 1. Les enseignements du compte (une version par code, dans sa langue — D-ETU-26).
    let courses: TeachingCourseSummary[];
    try {
      const { data } = await apiClient.get<TeachingCourseSummary[]>(`${TEACHING}/courses`, opts);
      courses = data ?? [];
    } catch (e) {
      if (!isTeachingRefusal(e)) throw e;
      // Refus (TEACHING_JOIN_REQUIRED…) : plus rien à relire ; la liste vide masque l'entrée (règle FIN).
      await removeTeachingCaches(ctx.ownerId, (n) => n === TEACHING_COURSES);
      await writeOwned(ctx.ownerId, TEACHING_COURSES, []);
      return;
    }
    await writeOwned(ctx.ownerId, TEACHING_COURSES, courses);
    // Parcours qui ne sont plus servis : oubliés.
    const listed = new Set(courses.map((c) => teachingCourseResource(c.id)));
    const names = await listOwnedResources(ctx.ownerId);
    await Promise.all(
      names.filter((n) => n.startsWith('teaching.course.') && !listed.has(n)).map((n) => removeOwned(ctx.ownerId, n)),
    );

    // 2. Chaque parcours.
    const details: TeachingCourseDetail[] = [];
    for (const c of courses) {
      try {
        const { data } = await apiClient.get<TeachingCourseDetail>(`${TEACHING}/courses/${c.id}`, opts);
        const detail = { ...data, parts: data?.parts ?? [], chapters: data?.chapters ?? [] };
        await writeOwned(ctx.ownerId, teachingCourseResource(c.id), detail);
        details.push(detail);
      } catch (e) {
        if (!isTeachingRefusal(e)) throw e;
        await removeOwned(ctx.ownerId, teachingCourseResource(c.id));
      }
    }

    // 3. Textes des chapitres disponibles, absents ou vieux de plus de 7 jours : cours les plus récemment suivis
    //    d'abord, puis ordre du serveur ; au plus 40 par passage, dans le plafond 300 chapitres / 20 Mo.
    // D-HL-34 (JP 08/12, lot OFF-6) : le préchargement des textes est du CONFORT — borné par le budget de stockage
    // adaptatif. Allocation nulle (moins de 500 Mo libres, pause de 7 jours après « Libérer l'espace », budget plein) :
    // aucun chapitre téléchargé ni rafraîchi, et le passage compte comme COMPLET (inutile de revenir toutes les 30 min).
    // Les étapes 1 et 2 (liste et parcours = essentiel) ne changent pas.
    const generation = comfortGeneration();
    const allowance = await teachingPreloadAllowance(ctx.ownerId);
    if (allowance <= 0) {
      await writeOwned<TeachingPackState>(ctx.ownerId, TEACHING_PACK_STATE, { completeAt: new Date().toISOString() });
      return;
    }
    const order = new Map(courses.map((c, i) => [c.id, i]));
    const activity = new Map(courses.map((c) => [c.id, c.lastActivityAt ?? '']));
    details.sort((a, b) => {
      const byActivity = (activity.get(b.id) ?? '').localeCompare(activity.get(a.id) ?? '');
      return byActivity !== 0 ? byActivity : (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
    });
    const index = await readChapterIndex(ctx.ownerId);
    const known = new Map(index.entries.map((e) => [e.id, e]));
    let count = index.entries.length;
    let bytes = indexBytes(index);
    let fetched = 0;
    let truncated = false;
    // D-HL-34 (JP 08/12) : plafond du passage = min(reste du plafond 20 Mo, allocation du budget).
    const passCap = Math.min(Math.max(0, TEACHING_MAX_BYTES - bytes), allowance);
    let passBytes = 0;
    const now = Date.now();
    outer: for (const course of details) {
      const chapters = [...course.chapters].filter((c) => c.available).sort((a, b) => a.orderIndex - b.orderIndex);
      for (const ch of chapters) {
        const entry = known.get(ch.id);
        if (entry && now - Date.parse(entry.at) < TEACHING_CHAPTER_MAX_AGE) continue;
        // Plafond atteint : plus de nouveau chapitre (ceux déjà gardés restent rafraîchis — `continue`, pas `break`).
        if (!entry && (count >= TEACHING_MAX_CHAPTERS || bytes >= TEACHING_MAX_BYTES || passBytes >= passCap)) continue;
        // D-HL-32 : un chapitre encore dû au-delà des 40 de ce passage → passage incomplet, repris au suivant.
        if (fetched >= CHAPTERS_PER_PASS) {
          truncated = true;
          break outer;
        }
        // D-HL-36 (JP 08/12, étape F) : « Libérer l'espace » pendant ce passage → arrêt, sans écrire `completeAt`
        // (le passage suivant relira la pause de 7 jours et n'écrira rien).
        if (comfortGeneration() !== generation) {
          truncated = true;
          break outer;
        }
        try {
          const { data } = await apiClient.get<TeachingChapterContent>(`${TEACHING}/chapters/${ch.id}`, opts);
          const chapter = { ...data, blocks: data?.blocks ?? [] };
          await saveTeachingChapter(ctx.ownerId, chapter);
          const size = JSON.stringify(chapter).length;
          bytes += size - (entry?.size ?? 0);
          passBytes += Math.max(0, size - (entry?.size ?? 0));
          if (!entry) count += 1;
          fetched += 1;
        } catch (e) {
          if (!isTeachingRefusal(e)) throw e;
          await forgetTeachingChapter(ctx.ownerId, ch.id);
        }
      }
    }
    // D-HL-32 : seul un passage complet ouvre la pause de 24 h.
    if (!truncated) {
      await writeOwned<TeachingPackState>(ctx.ownerId, TEACHING_PACK_STATE, { completeAt: new Date().toISOString() });
    }
  },
});

// ─── Migration des clés du lot FIN (§8.2, RG-HL-48) ───────────────────────────────────────────

const LEGACY_CACHE_PREFIX = 'shephr.teaching.v1.';
const LEGACY_PENDING_PREFIX = 'shephr.teaching.pending.v1.';
const RESOURCE_SAFE = /^[A-Za-z0-9-]{1,40}$/;

async function readLegacy<T>(key: string): Promise<T | null> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

async function removeLegacy(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  try {
    await AsyncStorage.multiRemove(keys);
  } catch {
    // Retenté à la prochaine prise de possession.
  }
}

/** Copie une ancienne clé de cache vers sa ressource ; vrai si la clé peut être supprimée. */
async function migrateCacheKey(ownerId: string, key: string, suffix: string): Promise<boolean> {
  if (suffix === 'index') return true; // remplacé par l'index du socle de l'enseignement
  const value = await readLegacy<unknown>(key);
  if (value == null) return true; // illisible : rien à reprendre
  if (suffix === 'courses') {
    if (!Array.isArray(value)) return true;
    if (await readOwned(ownerId, TEACHING_COURSES)) return true; // la ressource, plus récente, prime
    return writeOwned(ownerId, TEACHING_COURSES, value);
  }
  if (suffix.startsWith('course.')) {
    const id = suffix.slice('course.'.length);
    if (!RESOURCE_SAFE.test(id)) return true;
    if (await readOwned(ownerId, teachingCourseResource(id))) return true;
    return writeOwned(ownerId, teachingCourseResource(id), value);
  }
  if (!RESOURCE_SAFE.test(suffix)) return true;
  const chapter = value as TeachingChapterContent;
  if (!chapter || chapter.id !== suffix) return true;
  if (await readOwned(ownerId, teachingChapterResource(suffix))) return true;
  await saveTeachingChapter(ownerId, chapter);
  return !!(await readOwned(ownerId, teachingChapterResource(suffix)));
}

interface LegacyPendingEntry {
  position?: number;
  complete?: boolean;
}

/**
 * T1 — la file AsyncStorage du lot FIN (`shephr.teaching.pending.v1.{ownerId}`) et ses caches
 * (`shephr.teaching.v1.{ownerId}.*`) passent dans `teaching.local` et les ressources `teaching.*`. Les anciennes clés ne
 * sont supprimées qu'APRÈS une écriture réussie (disque plein : gardées pour le prochain essai). Rejouable sans
 * dommage : un objet local déjà présent pour un chapitre (plus récent) n'est pas écrasé.
 */
async function migrateLegacyTeaching(ownerId: string): Promise<void> {
  let keys: readonly string[];
  try {
    keys = await AsyncStorage.getAllKeys();
  } catch {
    return;
  }
  const cachePrefix = `${LEGACY_CACHE_PREFIX}${ownerId}.`;
  const removable: string[] = [];
  for (const key of keys.filter((k) => k.startsWith(cachePrefix))) {
    if (await migrateCacheKey(ownerId, key, key.slice(cachePrefix.length))) removable.push(key);
  }
  await removeLegacy(removable);

  const pendingKey = `${LEGACY_PENDING_PREFIX}${ownerId}`;
  if (!keys.includes(pendingKey)) return;
  const legacy = await readLegacy<Record<string, LegacyPendingEntry>>(pendingKey);
  const entries = Object.entries(legacy && typeof legacy === 'object' ? legacy : {}).filter(
    ([, e]) => e && (typeof e.position === 'number' || typeof e.complete === 'boolean'),
  );
  const created: LocalTeachingProgress[] = [];
  for (const [chapterId, e] of entries) {
    if (teachingStore.get().value.chapters[chapterId]) continue;
    const cached = await readOwned<TeachingChapterContent>(ownerId, teachingChapterResource(chapterId)).catch(() => null);
    created.push({
      clientId: newEventClientId(),
      chapterId,
      chapterTitle: teachingLabel(cached?.value ?? null),
      position: typeof e.position === 'number' ? e.position : null,
      complete: typeof e.complete === 'boolean' ? e.complete : null,
      changedAt: nextStamp(null),
      acceptedChangedAt: null,
      rejected: null,
    });
  }
  if (created.length > 0) {
    const ok = await teachingStore.update((value) => {
      const chapters = { ...value.chapters };
      for (const c of created) if (!chapters[c.chapterId]) chapters[c.chapterId] = c;
      return { ...value, chapters };
    });
    if (!ok) return; // disque plein : l'ancienne file est gardée, migration retentée (E3 / RG-HL-48)
    for (const c of created) await safeTouch({ clientId: c.clientId, kind: 'teaching.progress', summary: teachingSummary(c) });
  }
  await removeLegacy([pendingKey]);
}

// ─── Crochets de compte ───────────────────────────────────────────────────────────────────────

const reconcile = watchDismissed(teachingStore);

registerOfflineAccountHooks({
  async claim(ownerId) {
    await teachingStore.load(ownerId);
    await purgeOldRejected(teachingStore);
    reconcile(true);
    await migrateLegacyTeaching(ownerId);
    await requeueUnsent(teachingStore, ({ object }) => ({
      kind: 'teaching.progress',
      summary: teachingSummary(object as LocalTeachingProgress),
    }));
  },
  release() {
    teachingStore.release();
  },
});
