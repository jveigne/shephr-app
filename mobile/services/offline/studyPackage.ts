import { useSyncExternalStore } from 'react';
import { apiClient } from '@/services/apiClient';
import type { Language } from '@/services/authApi';
import type {
  StudyCatchUp,
  StudyLesson,
  StudyQuestionView,
  StudyRosterGuest,
  StudyRosterMember,
  StudySessionSummary,
  StudyUnit,
  StudyUnitForAssembly,
  StudyVerdict,
} from '@/services/assemblyApi';
import { readOwned, removeOwned, subscribeOwned, writeOwned } from '@/services/offline/ownedStore';
import { CONTENT_TIMEOUT_MS, STATE_TIMEOUT_MS } from '@/services/offline/network';
import { registerDownloadTask, type DownloadTask } from '@/services/offline/orchestrator';
import { isRightRefusal } from '@/services/offline/useOfflineResource';
import { toLocalDate } from '@/utils/format';

/**
 * D-HL-02 / D-HL-04 / D-HL-05 (JP 07/12, chantier « hors-ligne total », lot OFF-1, contrat 07_12_2026/02 §7.2) —
 * PAQUET HORS LIGNE de l'Étude « Le Message de Bertoua », en deux ressources de l'`ownedStore` :
 * <ul>
 *   <li>`study.content` — contenu du ministère, TOUTES les langues (D-HL-04), questions AVEC leurs corrigés
 *       (D-HL-02 : RG-ETU-12 levée pour ce paquet seulement, risque de triche accepté par JP), `leaderNotes` si le
 *       compte dirige une assemblée (RG-HL-02) ; ETag faible, requête conditionnelle (304), au plus une fois par
 *       24 h sauf connexion / « Mettre à jour maintenant » / `contentEtag` de l'état différent (RG-HL-34) ;</li>
 *   <li>`study.state` — état par assemblée du compte (mêmes champs que `/study/me`, plus la couverture, les séances
 *       récentes et « à confirmer » du dirigeant, les personnes du pilote), au plus une fois par 10 min.</li>
 * </ul>
 * Les deux sont téléchargés par l'ORCHESTRATEUR du socle (tâches enregistrées à l'import de ce module, l'état
 * d'abord), jamais par un écran : un écran lit le local ({@link useStudyPackage}) et ne bloque jamais (RG-HL-30).
 *
 * <p>Le web n'est pas concerné (D-WEB-01, « file hors ligne native ») : ces routes ne sont consommées que par le mobile.
 */

// ─── Miroirs (D-HL, 07/12) ────────────────────────────────────────────────────────────────────
// Mirrors com.excellence.back.assembly.AssemblyDtos (D-HL, 07/12)

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflinePart */
export interface StudyOfflinePart {
  partId: string;
  number: number;
  title: string;
  orderIndex: number;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflineLesson — RG-HL-01 / D-HL-02. */
export interface StudyOfflineLesson {
  chapterId: string;
  /** D-ETU-27 : identité toutes langues (`code:{code}#{n}` ou `chapter:{id}`). */
  lessonKey: string;
  number: number;
  title: string;
  portion: string | null;
  partNumber: number | null;
  orderIndex: number;
  questionCount: number;
  maxScore: number;
  topLevelNumbers: string[];
  /** RG-HL-02 : null si le compte ne dirige aucune assemblée. */
  leaderNotes: string | null;
  memberActions: string[] | null;
  /** TOUTES les questions par `orderIndex` ; `answerKey` / `expectedAnswer` RENSEIGNÉS (D-HL-02). */
  questions: StudyQuestionView[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflineUnit — une version d'unité. */
export interface StudyOfflineUnit {
  moduleId: string;
  /** `code`, sinon `module:{moduleId}`. */
  unitKey: string;
  code: string | null;
  language: Language;
  name: string;
  bookTitle: string | null;
  orderIndex: number;
  prerequisiteModuleId: string | null;
  leaderNotes: string | null;
  parts: StudyOfflinePart[];
  lessons: StudyOfflineLesson[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflineContent — `GET /study/offline/content`. */
export interface StudyOfflineContent {
  schemaVersion: number;
  ministryId: string | null;
  withLeaderNotes: boolean;
  units: StudyOfflineUnit[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyHistoryPeople (champ `people` de l'état). */
export interface StudyOfflinePeople {
  members: StudyRosterMember[];
  guests: StudyRosterGuest[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflineAssembly — RG-HL-04. */
export interface StudyOfflineAssembly {
  unitId: string;
  unitName: string;
  language: Language;
  leader: boolean;
  participant: boolean;
  free: boolean;
  canPilot: boolean;
  pilotLock: string | null;
  canSubscribe: boolean;
  currentSession: StudySessionSummary | null;
  catchUps: StudyCatchUp[];
  doneLessonKeys: string[];
  coveredQuestionKeys: string[];
  /** Dirigeant seulement (sinon []) : ≤ 30 séances CONFIRMÉES, plus récentes d'abord. */
  recentSessions: StudySessionSummary[];
  /** Dirigeant seulement : séances « à confirmer » (D-HL-07). */
  unconfirmedSessions: StudySessionSummary[];
  /** Pilote seulement (`canPilot`), sinon null. */
  people: StudyOfflinePeople | null;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflineState — `GET /study/offline/state`. */
export interface StudyOfflineState {
  serverTime: string;
  contentEtag: string;
  assemblies: StudyOfflineAssembly[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflineKind */
export type StudyOfflineKind = 'PILOT' | 'COPY' | 'CATCH_UP';
/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflineStatus */
export type StudyOfflineStatus = 'ACCEPTED' | 'DUPLICATE' | 'REJECTED' | 'RETRY';

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflineAnswer — valeurs nulles = effacement. */
export interface StudyOfflineAnswer {
  questionId: string;
  questionNumber: string;
  valueText: string | null;
  valueOptions: string[] | null;
  done: boolean | null;
  answeredAt: string;
  verdict: StudyVerdict | null;
  reviewedAt: string | null;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflinePaperCopy */
export interface StudyOfflinePaperCopy {
  userId: string | null;
  guestId: string | null;
  score: number;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflinePilot — D-HL-08. */
export interface StudyOfflinePilot {
  sessionId: string | null;
  unitId: string;
  chapterId: string;
  meetingDate: string;
  startQuestionNumber: string | null;
  lastQuestionNumber: string | null;
  openedAt: string;
  correctionAt: string | null;
  finishedAt: string | null;
  paperCopies: StudyOfflinePaperCopy[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflineCopy — D-HL-01. */
export interface StudyOfflineCopy {
  sessionId: string | null;
  unitId: string | null;
  chapterId: string | null;
  meetingDate: string | null;
  firstQuestionNumber: string | null;
  lastQuestionNumber: string | null;
  correctionStartedAt: string | null;
  answers: StudyOfflineAnswer[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflineCatchUp — RG-HL-21. */
export interface StudyOfflineCatchUp {
  sessionId: string;
  answers: StudyOfflineAnswer[];
  submit: boolean;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflineSyncItem — exactement l'objet de son `kind`. */
export interface StudyOfflineSyncItem {
  clientId: string;
  kind: StudyOfflineKind;
  pilot?: StudyOfflinePilot;
  copy?: StudyOfflineCopy;
  catchUp?: StudyOfflineCatchUp;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflineRefusal — refus partiel (réponse ou copie papier). */
export interface StudyOfflineRefusal {
  questionId: string | null;
  questionNumber: string | null;
  userId: string | null;
  guestId: string | null;
  code: string;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflineSyncResult */
export interface StudyOfflineSyncResult {
  clientId: string;
  kind: StudyOfflineKind;
  status: StudyOfflineStatus;
  code: string | null;
  message: string | null;
  details: Record<string, unknown> | null;
  sessionId: string | null;
  copyId: string | null;
  score: number | null;
  maxScore: number | null;
  ignoredQuestionIds: string[];
  refusedAnswers: StudyOfflineRefusal[];
  refusedPaperCopies: StudyOfflineRefusal[];
  catchUpOpened: boolean;
  session: StudySessionSummary | null;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyOfflineSyncResponse */
export interface StudyOfflineSyncResponse {
  serverTime: string;
  results: StudyOfflineSyncResult[];
}

// ─── Ressources et téléchargements ────────────────────────────────────────────────────────────

/** `OwnedEnvelope<StudyOfflineContent>`, `etag` = ETag reçu. */
export const STUDY_CONTENT = 'study.content';
/** `OwnedEnvelope<StudyOfflineState>`. */
export const STUDY_STATE = 'study.state';

const OFFLINE_BASE = '/api/church/assembly/study/offline';

/** Contenu vide : un refus de droit (interrupteur plateforme STUDY coupé) masque la tuile au lieu de la laisser « inconnue ». */
const EMPTY_CONTENT: StudyOfflineContent = { schemaVersion: 1, ministryId: null, withLeaderNotes: false, units: [] };

function readEtagHeader(headers: unknown): string | null {
  const h = headers as { etag?: unknown; get?: (n: string) => unknown } | null;
  const raw = typeof h?.get === 'function' ? h.get('etag') : h?.etag;
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

/**
 * `GET …/study/offline/content` avec `If-None-Match`, jeton épinglé, délai {@link CONTENT_TIMEOUT_MS}. 304 =
 * contenu inchangé. L'ETag peut manquer (Expo web : l'en-tête n'est pas exposé par CORS) — l'appelant retombe alors
 * sur `contentEtag` de l'état, qui est la même valeur (RG-HL-03 / §5.2).
 */
export async function fetchStudyContent(
  etag: string | null,
  token: string,
): Promise<{ notModified: true } | { notModified: false; etag: string | null; content: StudyOfflineContent }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (etag) headers['If-None-Match'] = etag;
  const res = await apiClient.get<StudyOfflineContent>(`${OFFLINE_BASE}/content`, {
    headers,
    timeout: CONTENT_TIMEOUT_MS,
    validateStatus: (s) => s === 200 || s === 304,
  });
  if (res.status === 304) return { notModified: true };
  const content = res.data && Array.isArray(res.data.units) ? res.data : EMPTY_CONTENT;
  return { notModified: false, etag: readEtagHeader(res.headers), content };
}

/** `GET …/study/offline/state`, jeton épinglé, délai {@link STATE_TIMEOUT_MS}. */
export async function fetchStudyState(token: string): Promise<StudyOfflineState> {
  const { data } = await apiClient.get<StudyOfflineState>(`${OFFLINE_BASE}/state`, {
    headers: { Authorization: `Bearer ${token}` },
    timeout: STATE_TIMEOUT_MS,
  });
  return {
    serverTime: data?.serverTime ?? new Date().toISOString(),
    contentEtag: data?.contentEtag ?? '',
    assemblies: (data?.assemblies ?? []).map((a) => ({
      ...a,
      catchUps: a.catchUps ?? [],
      doneLessonKeys: a.doneLessonKeys ?? [],
      coveredQuestionKeys: a.coveredQuestionKeys ?? [],
      recentSessions: a.recentSessions ?? [],
      unconfirmedSessions: a.unconfirmedSessions ?? [],
      people: a.people ? { members: a.people.members ?? [], guests: a.people.guests ?? [] } : null,
    })),
  };
}

/** Télécharge le contenu (conditionnel) et l'écrit sous `ownerId`. Un 403 de droit le remplace par un contenu vide. */
async function downloadContent(ownerId: string, token: string, fallbackEtag: string | null): Promise<void> {
  const env = await readOwned<StudyOfflineContent>(ownerId, STUDY_CONTENT);
  try {
    const res = await fetchStudyContent(env?.value ? env.etag : null, token);
    if (res.notModified) return;
    await writeOwned(ownerId, STUDY_CONTENT, res.content, res.etag ?? fallbackEtag);
  } catch (e) {
    if (isRightRefusal(e)) {
      await writeOwned(ownerId, STUDY_CONTENT, EMPTY_CONTENT, null);
      return;
    }
    throw e;
  }
}

/**
 * Tâche « état » (10 min) — d'abord, parce qu'elle dit aussi si le contenu a changé : `contentEtag` ≠ ETag gardé
 * (ou contenu absent) → le contenu est retéléchargé tout de suite, sans attendre ses 24 h (§7.2).
 */
export const studyStateTask: DownloadTask = {
  id: 'study.state',
  minIntervalMs: 10 * 60_000,
  full: true,
  async run({ ownerId, token }) {
    let state: StudyOfflineState;
    try {
      state = await fetchStudyState(token);
    } catch (e) {
      if (isRightRefusal(e)) {
        await removeOwned(ownerId, STUDY_STATE);
        await writeOwned(ownerId, STUDY_CONTENT, EMPTY_CONTENT, null);
        return;
      }
      throw e;
    }
    await writeOwned(ownerId, STUDY_STATE, state);
    const content = await readOwned<StudyOfflineContent>(ownerId, STUDY_CONTENT);
    if (!content || (state.contentEtag && content.etag !== state.contentEtag)) {
      await downloadContent(ownerId, token, state.contentEtag || null);
    }
  },
};

/** Tâche « contenu » (24 h, ou forcée à la connexion / « Mettre à jour maintenant ») : requête conditionnelle. */
export const studyContentTask: DownloadTask = {
  id: 'study.content',
  minIntervalMs: 24 * 60 * 60_000,
  full: true,
  async run({ ownerId, token }) {
    const state = await readOwned<StudyOfflineState>(ownerId, STUDY_STATE);
    await downloadContent(ownerId, token, state?.value?.contentEtag || null);
  },
};

// État d'abord, puis contenu (ordre d'enregistrement = ordre d'exécution, §3.6).
registerDownloadTask(studyStateTask);
registerDownloadTask(studyContentTask);

// ─── Lecture locale (jamais de réseau) ────────────────────────────────────────────────────────

export interface StudyPackageSnapshot {
  ownerId: string | null;
  content: StudyOfflineContent | null;
  contentSavedAt: string | null;
  state: StudyOfflineState | null;
  stateSavedAt: string | null;
}

const EMPTY: StudyPackageSnapshot = {
  ownerId: null,
  content: null,
  contentSavedAt: null,
  state: null,
  stateSavedAt: null,
};

let snapshot: StudyPackageSnapshot = EMPTY;
const listeners = new Set<() => void>();
let generation = 0;

function publish(next: StudyPackageSnapshot) {
  snapshot = next;
  listeners.forEach((l) => l());
}

async function reload(ownerId: string, resource: string | null): Promise<void> {
  const myGen = generation;
  const [content, state] = await Promise.all([
    resource === null || resource === STUDY_CONTENT ? readOwned<StudyOfflineContent>(ownerId, STUDY_CONTENT) : null,
    resource === null || resource === STUDY_STATE ? readOwned<StudyOfflineState>(ownerId, STUDY_STATE) : null,
  ]);
  if (myGen !== generation || snapshot.ownerId !== ownerId) return;
  const next = { ...snapshot };
  if (resource === null || resource === STUDY_CONTENT) {
    next.content = content?.value ?? null;
    next.contentSavedAt = content?.savedAt ?? null;
  }
  if (resource === null || resource === STUDY_STATE) {
    next.state = state?.value ?? null;
    next.stateSavedAt = state?.savedAt ?? null;
  }
  publish(next);
}

// Toute réécriture par l'orchestrateur met les écrans à jour.
subscribeOwned((ownerId, resource) => {
  if (ownerId !== snapshot.ownerId) return;
  if (resource !== STUDY_CONTENT && resource !== STUDY_STATE) return;
  void reload(ownerId, resource);
});

/** Charge le paquet du compte (appelé par la prise de possession, `studyLocal`). */
export async function loadStudyPackage(ownerId: string): Promise<void> {
  generation += 1;
  publish({ ...EMPTY, ownerId });
  await reload(ownerId, null);
}

/** Oubli du paquet en mémoire (changement de session, synchrone). */
export function releaseStudyPackage(): void {
  generation += 1;
  publish(EMPTY);
}

export function getStudyPackage(): StudyPackageSnapshot {
  return snapshot;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Abonnement hors React (revue OFF-1 : `studyLocal` complète ses instantanés et ses notes quand le paquet change). */
export function subscribeStudyPackage(listener: () => void): () => void {
  return subscribe(listener);
}

/** Local seulement, jamais de réseau ; se met à jour quand l'orchestrateur réécrit les ressources. */
export function useStudyPackage(): StudyPackageSnapshot {
  return useSyncExternalStore(subscribe, getStudyPackage, getStudyPackage);
}

// ─── Dérivations ──────────────────────────────────────────────────────────────────────────────

const MEETING_DAY_SHIFT_MS = 4 * 60 * 60_000;

/**
 * D-HL-06 (JP 07/12) — jour de réunion `YYYY-MM-DD` : date LOCALE du téléphone de (l'instant − 4 h). Une réunion qui
 * passe minuit reste sur son jour (cas L8) ; le serveur ne recalcule jamais ce jour pour un envoi hors ligne.
 */
export function meetingDay(at: Date): string {
  return toLocalDate(new Date(at.getTime() - MEETING_DAY_SHIFT_MS));
}

/** Leçon (et sa version d'unité) d'un chapitre ; null s'il n'est pas dans le contenu. */
export function lessonByChapter(
  content: StudyOfflineContent | null,
  chapterId: string | null | undefined,
): { unit: StudyOfflineUnit; lesson: StudyOfflineLesson } | null {
  if (!content || !chapterId) return null;
  for (const unit of content.units) {
    const lesson = unit.lessons.find((l) => l.chapterId === chapterId);
    if (lesson) return { unit, lesson };
  }
  return null;
}

/** D-ETU-27 — toutes les versions de langue d'une leçon. */
export function versionsByKey(content: StudyOfflineContent, lessonKey: string): StudyOfflineLesson[] {
  return content.units.flatMap((u) => u.lessons.filter((l) => l.lessonKey === lessonKey));
}

/** D-ETU-54 — la tuile n'apparaît que si le catalogue est non vide ; null = inconnu (rien de téléchargé). */
export function studyMenuVisible(content: StudyOfflineContent | null): boolean | null {
  if (!content) return null;
  return content.units.some((u) => u.lessons.length > 0);
}

/** D-ETU-42 / 43 — identité d'une question toutes versions confondues (miroir de `questionKey`). */
export function questionKey(lessonKey: string, number: string): string {
  return `${lessonKey}#Q${number}`;
}

/** §7.5.5 — questions couvertes par les séances locales du pilote, pas encore reflétées par l'état téléchargé. */
export interface LocalCoverage {
  coveredQuestionKeys: Set<string>;
}

/** Questions couvertes d'une assemblée : état téléchargé (couverture + leçons faites) + couverture locale. */
export function coveredOf(
  content: StudyOfflineContent,
  assembly: Pick<StudyOfflineAssembly, 'coveredQuestionKeys' | 'doneLessonKeys'>,
  overlay?: LocalCoverage | null,
): Set<string> {
  const covered = new Set<string>(assembly.coveredQuestionKeys);
  const done = new Set(assembly.doneLessonKeys);
  for (const u of content.units) {
    for (const l of u.lessons) {
      if (done.has(l.lessonKey)) l.topLevelNumbers.forEach((n) => covered.add(questionKey(l.lessonKey, n)));
    }
  }
  overlay?.coveredQuestionKeys.forEach((k) => covered.add(k));
  return covered;
}

/** D-ETU-42 — leçon faite : toutes ses questions de premier niveau couvertes (miroir de `lessonDone`). */
export function lessonDone(lesson: StudyOfflineLesson, covered: Set<string>): boolean {
  return (
    lesson.topLevelNumbers.length > 0 && lesson.topLevelNumbers.every((n) => covered.has(questionKey(lesson.lessonKey, n)))
  );
}

/**
 * D-ETU-39 / 49 — départ par défaut : première question de premier niveau non couverte, sinon (leçon entièrement
 * couverte) la première ; null pour une leçon sans question de premier niveau.
 */
export function nextStartNumber(lesson: StudyOfflineLesson, covered: Set<string>): string | null {
  const numbers = lesson.topLevelNumbers;
  return numbers.find((n) => !covered.has(questionKey(lesson.lessonKey, n))) ?? numbers[0] ?? null;
}

/**
 * D-ETU-26 — une version par unité (`unitKey`) : dans la langue de l'assemblée, sinon celle de plus petit
 * `orderIndex` ; résultat trié comme le catalogue d'une assemblée (langue de l'assemblée d'abord, puis `orderIndex`).
 * Tous les modules du contenu sont actifs (RG-HL-01). Miroir de `StudyServiceImpl.versionPerCode`.
 */
function versionPerCode(units: StudyOfflineUnit[], language: Language): StudyOfflineUnit[] {
  const better = (a: StudyOfflineUnit, b: StudyOfflineUnit) => {
    const la = a.language !== language ? 1 : 0;
    const lb = b.language !== language ? 1 : 0;
    return la !== lb ? la - lb : a.orderIndex - b.orderIndex;
  };
  const chosen = new Map<string, StudyOfflineUnit>();
  for (const u of units) {
    const cur = chosen.get(u.unitKey);
    if (!cur || better(u, cur) < 0) chosen.set(u.unitKey, u);
  }
  return [...chosen.values()].sort(better);
}

/**
 * Équivalent LOCAL de `GET /study/catalog?unitId=` (portage fidèle de `catalog(unitId)`), même forme que la réponse
 * du serveur pour réutiliser le rendu existant : version par code (D-ETU-26), leçons faites par couverture
 * (D-ETU-42), verrou du prérequis (D-ETU-19, prérequis absent du contenu = atteint), `nextQuestionNumber`
 * (D-ETU-49), `leaderNotes` gardées SEULEMENT pour le dirigeant de l'assemblée (RG-HL-36).
 */
export function assemblyCatalog(
  content: StudyOfflineContent,
  assembly: StudyOfflineAssembly,
  overlay?: LocalCoverage | null,
): StudyUnitForAssembly[] {
  const covered = coveredOf(content, assembly, overlay);
  const doneKeys = new Set<string>();
  for (const u of content.units) for (const l of u.lessons) if (lessonDone(l, covered)) doneKeys.add(l.lessonKey);
  const leader = assembly.leader;
  return versionPerCode(content.units, assembly.language).map((u) => {
    const prereq = u.prerequisiteModuleId ? content.units.find((x) => x.moduleId === u.prerequisiteModuleId) : null;
    const locked = !!prereq && !prereq.lessons.every((l) => doneKeys.has(l.lessonKey));
    const lessons: StudyLesson[] = u.lessons.map((l) => {
      const next = l.topLevelNumbers.find((n) => !covered.has(questionKey(l.lessonKey, n))) ?? null;
      return {
        chapterId: l.chapterId,
        number: l.number,
        title: l.title,
        portion: l.portion,
        partNumber: l.partNumber,
        questionCount: l.questionCount,
        maxScore: l.maxScore,
        leaderNotes: leader ? l.leaderNotes : null,
        memberActions: l.memberActions,
        nextQuestionNumber: next,
        topLevelNumbers: l.topLevelNumbers,
      };
    });
    const unit: StudyUnit = {
      moduleId: u.moduleId,
      code: u.code,
      name: u.name,
      bookTitle: u.bookTitle ?? '',
      language: u.language,
      orderIndex: u.orderIndex,
      prerequisiteModuleId: u.prerequisiteModuleId,
      leaderNotes: leader ? u.leaderNotes : null,
      lessons,
    };
    return {
      unit,
      locked,
      doneChapterIds: u.lessons.filter((l) => doneKeys.has(l.lessonKey)).map((l) => l.chapterId),
    };
  });
}

/** Assemblée de l'état téléchargé. */
export function stateAssembly(state: StudyOfflineState | null, unitId: string | null | undefined): StudyOfflineAssembly | null {
  if (!state || !unitId) return null;
  return state.assemblies.find((a) => a.unitId === unitId) ?? null;
}
