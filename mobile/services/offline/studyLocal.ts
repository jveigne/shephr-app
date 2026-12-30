import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';
import type {
  StudyQuestionView,
  StudySessionDetail,
  StudySessionSummary,
  StudyVerdict,
} from '@/services/assemblyApi';
import { newEventClientId } from '@/services/eventQueue';
import { currentOfflineOwner, readOwnedStrict, writeOwned } from '@/services/offline/ownedStore';
import {
  getOutboxSnapshot,
  removeFromOutbox,
  subscribeOutbox,
  touchOutbox,
  type OutboxKind,
  type OutboxSummary,
  type SendFailure,
} from '@/services/offline/outbox';
import { registerOfflineAccountHooks } from '@/services/offline/session';
import {
  getStudyPackage,
  lessonByChapter,
  loadStudyPackage,
  meetingDay,
  questionKey,
  releaseStudyPackage,
  stateAssembly,
  subscribeStudyPackage,
  type StudyOfflineContent,
  type StudyOfflineLesson,
  type StudyOfflineState,
  type StudyOfflineSyncResult,
  type StudyOfflineUnit,
} from '@/services/offline/studyPackage';
import { isAnsweredValue, normalizeStudyAnswer, orderOfTopNumber } from '@/utils/studyScoring';

/**
 * D-HL-01 / D-HL-08 / D-HL-10 (JP 07/12, chantier « hors-ligne total », lot OFF-1, contrat 07_12_2026/02 §7.3) —
 * ENREGISTREMENTS LOCAUX de l'Étude : copies (de séance, hors ligne, de rattrapage) et séances du pilote, écrits sur le
 * téléphone AVANT tout réseau, puis envoyés par la file du socle (`studySync`, `POST /study/offline/sync`).
 *
 * <p>D-HL-10 (JP 07/12) : sur le mobile, TOUTES les écritures de l'Étude passent par ici (fin de D-ETU-11 « pas de
 * clientId ni d'eventQueue » côté mobile ; le web garde son brouillon). Ressource `study.local` de l'`ownedStore`
 * (`WRITE_RESOURCES` : gardée à la déconnexion pour le même compte, D-HL-11).
 *
 * <p>Garanties (§7.3) : toute mutation pose `changedAt`, persiste, puis met en file (`touchOutbox`) ; une copie sans
 * aucune réponse n'est pas mise en file ; un refus reste visible jusqu'à son retrait de « Non synchronisé » (jamais de
 * perte silencieuse), le retrait supprimant l'objet s'il n'a jamais été accepté ; purge à 30 jours des objets
 * synchronisés et à jour (Q12).
 */

export type LocalCopyMode = 'SESSION' | 'OFFLINE' | 'CATCH_UP';
export type LocalPhase = 'ANSWERING' | 'CORRECTING' | 'CLOSED';

export interface LocalAnswer {
  questionId: string;
  questionNumber: string;
  valueText: string | null;
  valueOptions: string[] | null;
  done: boolean | null;
  /** ISO, horloge du téléphone à la saisie. */
  answeredAt: string;
  /** Avis du membre (OUVERTE), phase CORRECTING. */
  verdict: StudyVerdict | null;
  reviewedAt: string | null;
}

export interface LocalServerEcho {
  /** Réception du dernier ACCEPTED / DUPLICATE. */
  syncedAt: string;
  /** `changedAt` de l'état alors envoyé. */
  syncedChangedAt: string;
  sessionId: string | null;
  copyId: string | null;
  score: number | null;
  maxScore: number | null;
  ignoredQuestionIds: string[];
  catchUpOpened: boolean;
  session: StudySessionSummary | null;
}

export interface LocalLabels {
  unitName: string;
  moduleName: string;
  lessonNumber: number;
  lessonTitle: string;
}

export interface LocalRejection {
  code: string | null;
  message: string | null;
  /** JP 29/12 : `details` du serveur (`ASSEMBLY_CLOSED_ON_DATE` : statut et jour d'effet) ; absent d'un refus d'avant. */
  details?: Record<string, unknown> | null;
  at: string;
}

export interface LocalCopy {
  clientId: string;
  ownerId: string;
  mode: LocalCopyMode;
  /** null seulement pour un brouillon migré sans détail de séance (§7.7). */
  unitId: string | null;
  chapterId: string | null;
  lessonKey: string | null;
  /** D-HL-06. */
  meetingDate: string | null;
  sessionId: string | null;
  firstQuestionNumber: string | null;
  /** Fixé au passage en correction (membre) ; null = fin de la leçon. */
  lastQuestionNumber: string | null;
  phase: LocalPhase;
  correctionStartedAt: string | null;
  /** CATCH_UP : « Envoyer ma copie » demandé. */
  submitRequested: boolean;
  /** Par `questionId`. */
  answers: Record<string, LocalAnswer>;
  /** INSTANTANÉ des questions au démarrage (le contenu peut changer). */
  lesson: StudyOfflineLesson | null;
  /**
   * Revue OFF-1 (JP 07/12) — instantané tiré d'un DÉTAIL de séance (`lessonFromDetail`) : pour un membre pendant
   * REPONSES_OUVERTES, le serveur y masque corrigés et réponses attendues (RG-ETU-12). Remplacé par la leçon du
   * contenu téléchargé (même chapitre, mêmes ids de questions) dès qu'elle est sur le téléphone : la note provisoire
   * (D-HL-03) ne doit jamais se calculer sans les clés.
   */
  lessonMasked?: boolean;
  labels: LocalLabels;
  createdAt: string;
  changedAt: string;
  server: LocalServerEcho | null;
  rejected: LocalRejection | null;
}

export interface LocalPaperCopy {
  /** `u:${userId}` | `g:${guestId}`. */
  personKey: string;
  userId: string | null;
  guestId: string | null;
  displayName: string;
  /** 2 décimales max, 0 ≤ score ≤ barème de la plage. */
  score: number;
}

export interface LocalPilotSession {
  clientId: string;
  ownerId: string;
  unitId: string;
  chapterId: string;
  lessonKey: string;
  meetingDate: string;
  /** Séance en ligne reprise (§7.5.4) ou connue après le premier ACCEPTED. */
  sessionId: string | null;
  startQuestionNumber: string;
  lastQuestionNumber: string | null;
  openedAt: string;
  correctionAt: string | null;
  finishedAt: string | null;
  paperCopies: Record<string, LocalPaperCopy>;
  lesson: StudyOfflineLesson;
  labels: LocalLabels;
  createdAt: string;
  changedAt: string;
  server: LocalServerEcho | null;
  rejected: LocalRejection | null;
}

export interface StudyLocalSnapshot {
  ownerId: string | null;
  copies: LocalCopy[];
  pilots: LocalPilotSession[];
  /**
   * D-HL-40 (JP 08/12, lot OFF-6) : dernière saisie d'écran ANNULÉE parce que le disque a refusé l'écriture (ISO),
   * null sinon. En mémoire seulement ; les écrans affichent `errors.saveFailed` pendant 10 s.
   */
  writeFailedAt: string | null;
}

const RESOURCE = 'study.local';
const PURGE_AFTER_MS = 30 * 24 * 60 * 60_000;
const DRAFT_PREFIX = 'shephr.studyDraft.v1';

const EMPTY: StudyLocalSnapshot = { ownerId: null, copies: [], pilots: [], writeFailedAt: null };

let snapshot: StudyLocalSnapshot = EMPTY;
let generation = 0;
const listeners = new Set<() => void>();
let chain: Promise<unknown> = Promise.resolve();

/** Écritures sérialisées (une seule lecture-modification-écriture à la fois). */
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(task, task);
  chain = run.catch(() => undefined);
  return run;
}

function publish(next: StudyLocalSnapshot) {
  snapshot = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getStudyLocal(): StudyLocalSnapshot {
  return snapshot;
}

/** Local seulement (useSyncExternalStore). */
export function useStudyLocal(): StudyLocalSnapshot {
  return useSyncExternalStore(subscribe, getStudyLocal, getStudyLocal);
}

/** `changedAt` strictement croissant pour un même objet (deux saisies dans la même milliseconde). */
function nextStamp(prev: string | null): string {
  const now = Date.now();
  const prevMs = prev ? Date.parse(prev) : NaN;
  return new Date(Number.isFinite(prevMs) && prevMs >= now ? prevMs + 1 : now).toISOString();
}

function isUpToDate(o: { server: LocalServerEcho | null; changedAt: string }): boolean {
  return !!o.server && o.server.syncedChangedAt === o.changedAt;
}

/** Objet synchronisé et à jour (« Enregistré ✓ », §7.6). */
export function isLocalSynced(o: { server: LocalServerEcho | null; changedAt: string } | null | undefined): boolean {
  return !!o && isUpToDate(o);
}

/** `true` si l'écriture disque a réussi (disque plein → `false` : les données ne vivent qu'en mémoire). */
async function persist(): Promise<boolean> {
  const ownerId = snapshot.ownerId;
  if (!ownerId) return false;
  return writeOwned(ownerId, RESOURCE, { copies: snapshot.copies, pilots: snapshot.pilots });
}

/** Levée par les créations d'écran quand le disque refuse l'écriture (D-HL-40 b) : rien n'a été créé. */
export const OFFLINE_DISK_FULL = 'OFFLINE_DISK_FULL';

/** Vrai pour la levée {@link OFFLINE_DISK_FULL} d'une création d'écran (D-HL-40 b). */
export function isStudyDiskFull(e: unknown): boolean {
  return e instanceof Error && e.message === OFFLINE_DISK_FULL;
}

/**
 * D-HL-40 (b) (JP 08/12, lot OFF-6 — D-HL-31 étendue à l'Étude) : SAISIE D'ÉCRAN. Publie `next` puis l'écrit ; si le
 * disque refuse, l'état précédent est republié et réécrit (comme `LocalStore.commit` — remet aussi la mémoire de
 * l'`ownedStore`), `writeFailedAt` est posé et `false` est renvoyé : l'appelant ne met RIEN en file. À appeler dans
 * `serial` (aucune autre mutation ne peut s'intercaler).
 */
async function commitSnapshot(prev: StudyLocalSnapshot, next: StudyLocalSnapshot): Promise<boolean> {
  publish(next);
  if (await persist()) return true;
  if (snapshot === next) {
    publish({ ...prev, writeFailedAt: new Date().toISOString() });
    await persist();
    flagWriteFailed();
  }
  return false;
}

const WRITE_FAILED_VISIBLE_MS = 10_000;

/** Bandeau visible (10 s après le dernier `writeFailedAt`) — petit magasin à part, sans état React dérivé. */
let writeFailedVisible = false;
let writeFailedTimer: ReturnType<typeof setTimeout> | null = null;
const writeFailedListeners = new Set<() => void>();

function setWriteFailedVisible(v: boolean) {
  writeFailedVisible = v;
  writeFailedListeners.forEach((l) => l());
}

function flagWriteFailed() {
  if (writeFailedTimer) clearTimeout(writeFailedTimer);
  setWriteFailedVisible(true);
  writeFailedTimer = setTimeout(() => {
    writeFailedTimer = null;
    setWriteFailedVisible(false);
  }, WRITE_FAILED_VISIBLE_MS);
}

function subscribeWriteFailed(listener: () => void) {
  writeFailedListeners.add(listener);
  return () => {
    writeFailedListeners.delete(listener);
  };
}

const getWriteFailed = () => writeFailedVisible;

/** D-HL-40 (b) : vrai pendant 10 s après une saisie annulée faute de place (bandeau `errors.saveFailed`). */
export function useStudyWriteFailed(): boolean {
  return useSyncExternalStore(subscribeWriteFailed, getWriteFailed, getWriteFailed);
}

/** Libellé d'un élément de file (`offline.kinds.*`) : leçon et date de réunion, sans traduction stockée. */
function summaryOf(
  kind: OutboxKind | 'study.answers' | 'study.paperCopies',
  o: { labels: LocalLabels; meetingDate: string | null },
): OutboxSummary {
  const titleKey =
    kind === 'study.pilot'
      ? 'offline.kinds.studyPilot'
      : kind === 'study.catchUp'
        ? 'offline.kinds.studyCatchUp'
        : kind === 'study.answers'
          ? 'offline.kinds.studyAnswers'
          : kind === 'study.paperCopies'
            ? 'offline.kinds.studyPaperCopies'
            : 'offline.kinds.studyCopy';
  const l = o.labels;
  const lesson = [l.moduleName, l.lessonTitle ? `${l.lessonNumber}. ${l.lessonTitle}` : String(l.lessonNumber)]
    .filter(Boolean)
    .join(' — ');
  return { titleKey, params: { lesson, date: displayDay(o.meetingDate) } };
}

/** `YYYY-MM-DD` → `DD/MM/YYYY` (libellé neutre, stocké dans la file). */
function displayDay(day: string | null): string {
  if (!day) return '';
  const [y, m, d] = day.split('-');
  return y && m && d ? `${d}/${m}/${y}` : day;
}

export function summaryForPartial(clientId: string, kind: 'study.answers' | 'study.paperCopies'): OutboxSummary {
  const o = findCopy(clientId) ?? findPilot(clientId);
  return o
    ? summaryOf(kind, o)
    : { titleKey: kind === 'study.answers' ? 'offline.kinds.studyAnswers' : 'offline.kinds.studyPaperCopies', params: { lesson: '', date: '' } };
}

function copyKind(c: LocalCopy): OutboxKind {
  return c.mode === 'CATCH_UP' ? 'study.catchUp' : 'study.copy';
}

/** Une copie part dès qu'elle a une réponse (même effacée ensuite) ou, en rattrapage, un envoi demandé. */
function copyQueueable(c: LocalCopy): boolean {
  return Object.keys(c.answers).length > 0 || (c.mode === 'CATCH_UP' && c.submitRequested);
}

/**
 * Mise en file APRÈS l'écriture de `study.local` : deux écritures non atomiques. Revue OFF-1 (JP 07/12) : un échec ici
 * (déconnexion entre les deux étapes → OUTBOX_NO_OWNER, téléphone éteint, disque plein) ne perd rien — `study.local` fait
 * foi et {@link requeueUnsent} remet en file, à chaque prise de possession, tout objet ni à jour ni refusé absent de la
 * file. L'erreur n'est donc jamais propagée à l'écran (qui l'avalerait sans rien dire).
 */
async function safeTouch(input: Parameters<typeof touchOutbox>[0]): Promise<void> {
  try {
    await touchOutbox(input);
  } catch {
    // Rattrapé par requeueUnsent à la prochaine prise de possession.
  }
}

async function queueCopy(c: LocalCopy | undefined): Promise<void> {
  if (!c || !copyQueueable(c)) return;
  await safeTouch({ clientId: c.clientId, kind: copyKind(c), summary: summaryOf(copyKind(c), c) });
}

async function queuePilot(p: LocalPilotSession | undefined): Promise<void> {
  if (!p) return;
  await safeTouch({ clientId: p.clientId, kind: 'study.pilot', summary: summaryOf('study.pilot', p) });
}

export function findCopy(clientId: string): LocalCopy | undefined {
  return snapshot.copies.find((c) => c.clientId === clientId);
}

export function findPilot(clientId: string): LocalPilotSession | undefined {
  return snapshot.pilots.find((p) => p.clientId === clientId);
}

/** Copie locale d'une séance du serveur (par `sessionId`, ou par l'écho reçu). */
export function copyForSession(sessionId: string): LocalCopy | undefined {
  return snapshot.copies.find((c) => c.sessionId === sessionId || c.server?.sessionId === sessionId);
}

/** §7.5.4 — séance locale du pilote qui a repris une séance du serveur. */
export function pilotForSession(sessionId: string): LocalPilotSession | undefined {
  return snapshot.pilots.find((p) => p.sessionId === sessionId || p.server?.sessionId === sessionId);
}

/** Copie du pilote associée à une séance de pilote (même clé de fusion, ou même séance). */
function pilotCopyOf(p: LocalPilotSession, copies: LocalCopy[]): LocalCopy | undefined {
  return copies.find(
    (c) =>
      c.mode !== 'CATCH_UP' &&
      ((p.sessionId != null && c.sessionId === p.sessionId) ||
        (c.unitId === p.unitId && c.lessonKey === p.lessonKey && c.meetingDate === p.meetingDate)),
  );
}

export function pilotCopy(p: LocalPilotSession): LocalCopy | undefined {
  return pilotCopyOf(p, snapshot.copies);
}

function labelsOf(unit: StudyOfflineUnit, lesson: StudyOfflineLesson, unitName: string): LocalLabels {
  return { unitName, moduleName: unit.name, lessonNumber: lesson.number, lessonTitle: lesson.title };
}

/**
 * Applique `fn` à la copie `clientId`, persiste ; renvoie la copie modifiée (undefined si absente). D-HL-40 (b) :
 * `screen` = saisie d'écran — disque refusé → annulée, undefined (rien à mettre en file). Sans `screen` (échos du
 * serveur, réparations) : écriture actuelle, la valeur reste en mémoire.
 */
async function updateCopy(
  clientId: string,
  fn: (c: LocalCopy) => LocalCopy | null,
  screen = false,
): Promise<LocalCopy | undefined> {
  return serial(async () => {
    const cur = snapshot.copies.find((c) => c.clientId === clientId);
    if (!cur) return undefined;
    const next = fn(cur);
    if (!next) return undefined;
    const prev = snapshot;
    const after = { ...snapshot, copies: snapshot.copies.map((c) => (c.clientId === clientId ? next : c)) };
    if (screen) return (await commitSnapshot(prev, after)) ? next : undefined;
    publish(after);
    await persist();
    return next;
  });
}

/** Séances du pilote — toujours des saisies d'écran : D-HL-40 (b), disque refusé → annulée, undefined. */
async function updatePilot(
  clientId: string,
  fn: (p: LocalPilotSession, copies: LocalCopy[]) => { pilot: LocalPilotSession; copy?: LocalCopy } | null,
): Promise<{ pilot: LocalPilotSession; copy?: LocalCopy } | undefined> {
  return serial(async () => {
    const cur = snapshot.pilots.find((p) => p.clientId === clientId);
    if (!cur) return undefined;
    const res = fn(cur, snapshot.copies);
    if (!res) return undefined;
    const ok = await commitSnapshot(snapshot, {
      ...snapshot,
      pilots: snapshot.pilots.map((p) => (p.clientId === clientId ? res.pilot : p)),
      copies: res.copy ? snapshot.copies.map((c) => (c.clientId === res.copy!.clientId ? res.copy! : c)) : snapshot.copies,
    });
    return ok ? res : undefined;
  });
}

// ─── Copies ───────────────────────────────────────────────────────────────────────────────────

/**
 * RG-HL-37 — rouvre la copie existante de même séance (`sessionId`) ou de même clé (assemblée, leçon toutes langues,
 * jour de réunion), sinon la crée (non mise en file tant qu'aucune réponse n'est saisie).
 */
export async function openLocalCopy(input: {
  mode: LocalCopyMode;
  unitId: string;
  lesson: StudyOfflineLesson;
  unit: StudyOfflineUnit;
  meetingDate: string;
  firstQuestionNumber: string | null;
  sessionId: string | null;
  unitName: string;
  /** Leçon tirée d'un détail de séance (corrigés possiblement masqués). */
  lessonMasked?: boolean;
}): Promise<LocalCopy> {
  return serial(async () => {
    const ownerId = snapshot.ownerId;
    if (!ownerId) throw new Error('STUDY_LOCAL_NO_OWNER');
    // Un rattrapage (D-ETU-44) a sa propre copie : il ne reprend jamais la copie de séance de la même séance
    // (cas D-ETU-47, réponses reportées), et inversement.
    const sameMode = (c: LocalCopy) => (input.mode === 'CATCH_UP') === (c.mode === 'CATCH_UP');
    const existing = snapshot.copies.find(
      (c) =>
        (input.sessionId != null &&
          sameMode(c) &&
          (c.sessionId === input.sessionId || c.server?.sessionId === input.sessionId)) ||
        (input.mode !== 'CATCH_UP' &&
          c.mode !== 'CATCH_UP' &&
          c.unitId === input.unitId &&
          c.lessonKey === input.lesson.lessonKey &&
          c.meetingDate === input.meetingDate),
    );
    if (existing) {
      // Une copie migrée réduite (§7.7) gagne ici son contexte ; un instantané masqué est remplacé par une leçon
      // complète (revue OFF-1).
      const upgrade = !!existing.lessonMasked && !input.lessonMasked;
      if (!existing.lesson || !existing.unitId || upgrade) {
        const filled: LocalCopy = {
          ...existing,
          unitId: existing.unitId ?? input.unitId,
          chapterId: existing.chapterId ?? input.lesson.chapterId,
          lessonKey: existing.lessonKey ?? input.lesson.lessonKey,
          meetingDate: existing.meetingDate ?? input.meetingDate,
          firstQuestionNumber: existing.firstQuestionNumber ?? input.firstQuestionNumber,
          lesson: existing.lesson && !upgrade ? existing.lesson : input.lesson,
          lessonMasked: existing.lesson && !upgrade ? existing.lessonMasked : !!input.lessonMasked,
          labels: labelsOf(input.unit, input.lesson, input.unitName),
        };
        // D-HL-40 (b) (JP 08/12, étape F) : compléter une copie EXISTANTE est une réparation interne (leçon masquée,
        // copie migrée réduite, contrat 06 §6.2) — écriture actuelle : disque refusé → copie complétée en mémoire,
        // jamais une copie déjà enregistrée rendue inaccessible.
        publish({ ...snapshot, copies: snapshot.copies.map((c) => (c.clientId === existing.clientId ? filled : c)) });
        await persist();
        return filled;
      }
      return existing;
    }
    const now = new Date().toISOString();
    const copy: LocalCopy = {
      clientId: newEventClientId(),
      ownerId,
      mode: input.mode,
      unitId: input.unitId,
      chapterId: input.lesson.chapterId,
      lessonKey: input.lesson.lessonKey,
      meetingDate: input.meetingDate,
      sessionId: input.sessionId,
      firstQuestionNumber: input.firstQuestionNumber,
      lastQuestionNumber: null,
      phase: 'ANSWERING',
      correctionStartedAt: null,
      submitRequested: false,
      answers: {},
      lesson: input.lesson,
      lessonMasked: !!input.lessonMasked,
      labels: labelsOf(input.unit, input.lesson, input.unitName),
      createdAt: now,
      changedAt: now,
      server: null,
      rejected: null,
    };
    // D-HL-40 (b) : disque refusé → aucune copie créée, l'écran le dit.
    if (!(await commitSnapshot(snapshot, { ...snapshot, copies: [...snapshot.copies, copy] }))) {
      throw new Error(OFFLINE_DISK_FULL);
    }
    return copy;
  });
}

/**
 * Saisie d'une réponse. `false` si la phase n'est plus la saisie (sauf rattrapage), si la question n'est pas dans
 * l'instantané, ou si la forme serait refusée par le serveur (§9.3). Une réponse vidée reste comme EFFACEMENT.
 */
export async function setLocalAnswer(
  clientId: string,
  answer: Pick<LocalAnswer, 'questionId' | 'questionNumber' | 'valueText' | 'valueOptions' | 'done'>,
): Promise<boolean> {
  const next = await updateCopy(clientId, (c) => {
    if (c.mode !== 'CATCH_UP' && c.phase !== 'ANSWERING') return null;
    if (c.mode === 'CATCH_UP' && c.submitRequested) return null;
    const q = c.lesson?.questions.find((x) => x.id === answer.questionId);
    if (!q) return null;
    const n = normalizeStudyAnswer(q, answer);
    if (!n.ok) return null;
    const v = n.value;
    // Revue OFF-1 (JP 07/12) : le texte est gardé BRUT (espaces et retours à la ligne en cours de frappe compris) ; il
    // n'est rogné qu'à l'envoi (`studySync.answersOf`) — la notation lit des blancs au sens de Java (isBlank), comme le
    // serveur. Rogner ici effaçait l'espace tapée en fin de mot dans le champ contrôlé.
    const raw = answer.valueText ?? null;
    const entry: LocalAnswer = {
      questionId: q.id,
      questionNumber: q.number,
      valueText: v?.valueText != null ? raw : v === null && raw != null && raw.length > 0 ? raw : null,
      valueOptions: v?.valueOptions ?? null,
      done: v ? v.done : null,
      answeredAt: new Date().toISOString(),
      verdict: null,
      reviewedAt: null,
    };
    return { ...c, answers: { ...c.answers, [q.id]: entry }, changedAt: nextStamp(c.changedAt) };
  }, true);
  if (!next) return false;
  await queueCopy(next);
  return true;
}

/** Membre (hors ligne) : la correction commence — réponses figées, fin de plage fixée (null = fin de la leçon). */
export async function startLocalCorrection(clientId: string, lastQuestionNumber: string | null): Promise<void> {
  const next = await updateCopy(clientId, (c) =>
    c.phase !== 'ANSWERING'
      ? null
      : {
          ...c,
          phase: 'CORRECTING',
          lastQuestionNumber,
          correctionStartedAt: new Date().toISOString(),
          changedAt: nextStamp(c.changedAt),
        },
    true,
  );
  await queueCopy(next);
}

/** D-HL-09 (JP 07/12) — le membre pose lui-même l'avis d'une OUVERTE répondue (phase CORRECTING). */
export async function setLocalVerdict(clientId: string, questionId: string, verdict: StudyVerdict): Promise<void> {
  const next = await updateCopy(clientId, (c) => {
    if (c.phase !== 'CORRECTING') return null;
    const a = c.answers[questionId];
    const q = c.lesson?.questions.find((x) => x.id === questionId);
    if (!a || !q || q.type !== 'OUVERTE' || !isAnsweredValue(a)) return null;
    return {
      ...c,
      answers: { ...c.answers, [questionId]: { ...a, verdict, reviewedAt: new Date().toISOString() } },
      changedAt: nextStamp(c.changedAt),
    };
  }, true);
  await queueCopy(next);
}

/** Phase CLOSED (lecture complète). Ne change rien de ce qui est envoyé : ni `changedAt` ni mise en file. */
export async function closeLocalCopy(clientId: string): Promise<void> {
  await updateCopy(clientId, (c) =>
    c.phase === 'CLOSED'
      ? null
      : { ...c, phase: 'CLOSED', correctionStartedAt: c.correctionStartedAt ?? new Date().toISOString() },
    true,
  );
}

/** RG-HL-21 — « Envoyer ma copie » d'un rattrapage : part à la prochaine synchronisation. */
export async function requestCatchUpSubmit(clientId: string): Promise<void> {
  const next = await updateCopy(clientId, (c) =>
    c.mode !== 'CATCH_UP' || c.submitRequested ? null : { ...c, submitRequested: true, changedAt: nextStamp(c.changedAt) },
    true,
  );
  await queueCopy(next);
}

/**
 * §7.6 — la copie d'une séance du serveur suit son statut connu : CORRECTION → CORRECTING (début et fin de plage du
 * serveur), TERMINEE (hors rattrapage) → CLOSED. Rien n'est remis en file (le serveur a ses propres horodatages).
 */
export async function followServerSession(clientId: string, s: StudySessionSummary): Promise<void> {
  await updateCopy(clientId, (c) => {
    if (c.mode === 'CATCH_UP') return null;
    const first = c.firstQuestionNumber ?? s.firstQuestionNumber ?? null;
    if (s.status === 'CORRECTION' && c.phase === 'ANSWERING') {
      return {
        ...c,
        phase: 'CORRECTING',
        firstQuestionNumber: first,
        lastQuestionNumber: s.lastQuestionNumber ?? null,
        correctionStartedAt: s.correctionAt ?? new Date().toISOString(),
      };
    }
    if (s.status === 'TERMINEE' && c.phase !== 'CLOSED') {
      return {
        ...c,
        phase: 'CLOSED',
        firstQuestionNumber: first,
        lastQuestionNumber: s.lastQuestionNumber ?? c.lastQuestionNumber,
        correctionStartedAt: c.correctionStartedAt ?? s.correctionAt ?? s.finishedAt ?? null,
      };
    }
    if ((s.status === 'CORRECTION' || s.status === 'TERMINEE') && c.lastQuestionNumber !== (s.lastQuestionNumber ?? null)) {
      return { ...c, lastQuestionNumber: s.lastQuestionNumber ?? null };
    }
    return null;
  });
}

/**
 * §7.6 — une copie locale VIDE est amorcée par la copie du serveur (`myCopy`), sans mise en file : l'écho est posé
 * comme à jour (rien à renvoyer).
 */
export async function seedFromServerCopy(clientId: string, detail: StudySessionDetail): Promise<void> {
  const my = detail.myCopy;
  if (!my || my.answers.length === 0) return;
  await updateCopy(clientId, (c) => {
    if (Object.keys(c.answers).length > 0) return null;
    const byId = new Map(detail.questions.map((q) => [q.id, q]));
    const answers: Record<string, LocalAnswer> = {};
    for (const a of my.answers) {
      const q = byId.get(a.questionId) ?? c.lesson?.questions.find((x) => x.id === a.questionId);
      if (!q) continue;
      answers[a.questionId] = {
        questionId: a.questionId,
        questionNumber: q.number,
        valueText: a.valueText,
        valueOptions: a.valueOptions,
        done: a.done,
        answeredAt: a.answeredAt ?? new Date().toISOString(),
        verdict: a.verdict,
        reviewedAt: a.verdict ? new Date().toISOString() : null,
      };
    }
    const changedAt = nextStamp(c.changedAt);
    return {
      ...c,
      answers,
      changedAt,
      server: {
        syncedAt: new Date().toISOString(),
        syncedChangedAt: changedAt,
        sessionId: detail.session.id,
        copyId: my.id,
        score: my.score,
        maxScore: my.maxScore,
        ignoredQuestionIds: [],
        catchUpOpened: false,
        session: detail.session,
      },
    };
  });
}

/** Unité minimale (libellés seulement) quand le contenu téléchargé n'a pas la leçon d'une séance du serveur. */
export function stubStudyUnit(moduleName: string, s: StudySessionSummary | null): StudyOfflineUnit {
  return {
    moduleId: s?.moduleId ?? '',
    unitKey: '',
    code: s?.moduleCode ?? null,
    language: s?.moduleLanguage ?? 'FR',
    name: moduleName,
    bookTitle: null,
    orderIndex: 0,
    prerequisiteModuleId: null,
    leaderNotes: null,
    parts: [],
    lessons: [],
  };
}

/**
 * Copie d'une séance annulée en ligne par le dirigeant (D-ETU-22) : retirée du téléphone et de la file (un envoi
 * déjà en vol trouvera l'objet disparu : `done`, jamais un faux refus).
 */
export async function discardLocalCopy(clientId: string): Promise<void> {
  await removeFromOutbox(clientId);
  const restored = await serial(async () => {
    const cur = snapshot.copies.find((c) => c.clientId === clientId);
    if (!cur) return undefined;
    // D-HL-40 (b) : disque refusé → la copie reste (mémoire = disque) ; bandeau `errors.saveFailed`.
    const ok = await commitSnapshot(snapshot, { ...snapshot, copies: snapshot.copies.filter((c) => c.clientId !== clientId) });
    return ok ? undefined : cur;
  });
  // D-HL-40 (b) (JP 08/12, étape F) : état précédent rétabli JUSQU'À la file — la copie restée sur le téléphone y
  // revient (sinon elle n'attendrait que `requeueUnsent`, à la prochaine prise de possession).
  if (restored) await queueCopy(restored);
}

/** Ce qu'il faut savoir d'une séance du serveur pour y rattacher une copie locale (§7.6). */
export interface ServerSessionRef {
  sessionId: string;
  unitId: string;
  unitName: string;
  chapterId: string;
  moduleName: string;
  firstQuestionNumber: string | null;
  meetingDate: string;
}

/**
 * §7.6 — copie locale d'une séance du serveur (mode SESSION, ou CATCH_UP pour un rattrapage) : la leçon vient du
 * contenu téléchargé, sinon du détail reçu ; null si ni l'un ni l'autre n'est connu (rien à saisir encore).
 */
export async function openServerSessionCopy(
  mode: 'SESSION' | 'CATCH_UP',
  ref: ServerSessionRef,
  detail?: StudySessionDetail | null,
): Promise<LocalCopy | null> {
  const found = lessonByChapter(getStudyPackage().content, ref.chapterId);
  const lesson = found?.lesson ?? (detail ? lessonFromDetail(detail) : null);
  if (!lesson) return null;
  const lessonMasked = !found;
  const unit: StudyOfflineUnit = found?.unit ?? stubStudyUnit(ref.moduleName, detail?.session ?? null);
  return openLocalCopy({
    mode,
    unitId: ref.unitId,
    lesson,
    unit,
    meetingDate: ref.meetingDate,
    firstQuestionNumber: ref.firstQuestionNumber,
    sessionId: ref.sessionId,
    unitName: ref.unitName,
    lessonMasked,
  });
}

// ─── Séances du pilote ────────────────────────────────────────────────────────────────────────

/**
 * D-HL-08 / D-HL-13 / RG-HL-37 (JP 07/12) — séance née sur le téléphone du pilote (hors ligne, ou reprise d'une séance
 * du serveur quand le réseau tombe, §7.5.4). Une seule par (assemblée, leçon, jour) : sinon `ALREADY_TODAY`. Crée aussi
 * la copie du pilote (OFFLINE, ou SESSION si la séance est connue).
 */
export async function startPilotSession(input: {
  clientId?: string;
  unitId: string;
  lesson: StudyOfflineLesson;
  unit: StudyOfflineUnit;
  meetingDate: string;
  startQuestionNumber: string;
  sessionId: string | null;
  openedAt?: string;
  unitName: string;
}): Promise<LocalPilotSession | 'ALREADY_TODAY'> {
  const res = await serial(async (): Promise<LocalPilotSession | 'ALREADY_TODAY'> => {
    const ownerId = snapshot.ownerId;
    if (!ownerId) throw new Error('STUDY_LOCAL_NO_OWNER');
    const same = snapshot.pilots.find(
      (p) =>
        (input.clientId && p.clientId === input.clientId) ||
        (input.sessionId != null && (p.sessionId === input.sessionId || p.server?.sessionId === input.sessionId)),
    );
    if (same) return same;
    const sameDay = snapshot.pilots.find(
      (p) => p.unitId === input.unitId && p.lessonKey === input.lesson.lessonKey && p.meetingDate === input.meetingDate,
    );
    if (sameDay) return 'ALREADY_TODAY';
    const now = new Date().toISOString();
    const labels = labelsOf(input.unit, input.lesson, input.unitName);
    const pilot: LocalPilotSession = {
      clientId: input.clientId ?? newEventClientId(),
      ownerId,
      unitId: input.unitId,
      chapterId: input.lesson.chapterId,
      lessonKey: input.lesson.lessonKey,
      meetingDate: input.meetingDate,
      sessionId: input.sessionId,
      startQuestionNumber: input.startQuestionNumber,
      lastQuestionNumber: null,
      openedAt: input.openedAt ?? now,
      correctionAt: null,
      finishedAt: null,
      paperCopies: {},
      lesson: input.lesson,
      labels,
      createdAt: now,
      changedAt: now,
      server: null,
      rejected: null,
    };
    let copies = snapshot.copies;
    if (!pilotCopyOf(pilot, copies)) {
      const copy: LocalCopy = {
        clientId: newEventClientId(),
        ownerId,
        mode: input.sessionId ? 'SESSION' : 'OFFLINE',
        unitId: input.unitId,
        chapterId: input.lesson.chapterId,
        lessonKey: input.lesson.lessonKey,
        meetingDate: input.meetingDate,
        sessionId: input.sessionId,
        firstQuestionNumber: input.startQuestionNumber,
        lastQuestionNumber: null,
        phase: 'ANSWERING',
        correctionStartedAt: null,
        submitRequested: false,
        answers: {},
        lesson: input.lesson,
        labels,
        createdAt: now,
        changedAt: now,
        server: null,
        rejected: null,
      };
      copies = [...copies, copy];
    }
    // D-HL-40 (b) : disque refusé → aucune séance créée, rien en file, l'écran le dit.
    if (!(await commitSnapshot(snapshot, { ...snapshot, pilots: [...snapshot.pilots, pilot], copies }))) {
      throw new Error(OFFLINE_DISK_FULL);
    }
    return pilot;
  });
  if (res !== 'ALREADY_TODAY') await queuePilot(res);
  return res;
}

/** La séance du pilote passe en correction ; sa propre copie aussi, avec la même fin de plage. */
export async function pilotStartCorrection(clientId: string, lastQuestionNumber: string | null): Promise<void> {
  const res = await updatePilot(clientId, (p, copies) => {
    if (p.correctionAt || p.finishedAt) return null;
    const now = new Date().toISOString();
    const pilot = { ...p, correctionAt: now, lastQuestionNumber, changedAt: nextStamp(p.changedAt) };
    const c = pilotCopyOf(p, copies);
    const copy =
      c && c.phase === 'ANSWERING'
        ? { ...c, phase: 'CORRECTING' as const, lastQuestionNumber, correctionStartedAt: now, changedAt: nextStamp(c.changedAt) }
        : undefined;
    return { pilot, copy };
  });
  await queuePilot(res?.pilot);
  await queueCopy(res?.copy);
}

/** Fin de la séance du pilote (`correctionAt` posé s'il manque) ; sa copie passe en lecture. */
export async function pilotFinish(clientId: string): Promise<void> {
  const res = await updatePilot(clientId, (p, copies) => {
    if (p.finishedAt) return null;
    const now = new Date().toISOString();
    const pilot = { ...p, correctionAt: p.correctionAt ?? now, finishedAt: now, changedAt: nextStamp(p.changedAt) };
    const c = pilotCopyOf(p, copies);
    const copy =
      c && c.phase !== 'CLOSED'
        ? {
            ...c,
            phase: 'CLOSED' as const,
            lastQuestionNumber: c.phase === 'ANSWERING' ? p.lastQuestionNumber : c.lastQuestionNumber,
            correctionStartedAt: c.correctionStartedAt ?? pilot.correctionAt,
            changedAt: nextStamp(c.changedAt),
          }
        : undefined;
    return { pilot, copy };
  });
  await queuePilot(res?.pilot);
  await queueCopy(res?.copy);
}

/**
 * D-ETU-48 / D-HL-08 — note d'une copie papier (phases correction et terminée seulement). `score` null = retirer,
 * seulement si la séance n'a jamais été acceptée (sinon le serveur l'a déjà : `false`).
 */
export async function setPaperCopy(
  clientId: string,
  person: { userId?: string; guestId?: string; displayName: string },
  score: number | null,
): Promise<boolean> {
  const personKey = person.userId ? `u:${person.userId}` : person.guestId ? `g:${person.guestId}` : null;
  if (!personKey) return false;
  const res = await updatePilot(clientId, (p) => {
    if (!p.correctionAt) return null;
    const paperCopies = { ...p.paperCopies };
    if (score == null) {
      if (!paperCopies[personKey] || p.server) return null;
      delete paperCopies[personKey];
    } else {
      paperCopies[personKey] = {
        personKey,
        userId: person.userId ?? null,
        guestId: person.guestId ?? null,
        displayName: person.displayName,
        score,
      };
    }
    return { pilot: { ...p, paperCopies, changedAt: nextStamp(p.changedAt) } };
  });
  if (!res) return false;
  await queuePilot(res.pilot);
  return true;
}

/**
 * Annule une séance du pilote JAMAIS acceptée : retirée de la file et du téléphone (avec la copie du pilote). `false`
 * si le serveur en a déjà reçu une version (l'annuler demande le réseau, `study.offline.cancelNeedsNetwork`).
 */
export async function cancelPilotSession(clientId: string): Promise<boolean> {
  const p = findPilot(clientId);
  if (!p) return true;
  if (p.server) return false;
  if (!(await removeFromOutbox(clientId))) return false;
  const c = pilotCopy(p);
  if (c && !c.server) await removeFromOutbox(c.clientId);
  const saved = await serial(() =>
    commitSnapshot(snapshot, {
      ...snapshot,
      pilots: snapshot.pilots.filter((x) => x.clientId !== clientId),
      copies: c && !c.server ? snapshot.copies.filter((x) => x.clientId !== c.clientId) : snapshot.copies,
    }),
  );
  // D-HL-40 (b) (JP 08/12, étape F) : disque refusé → la séance reste sur le téléphone ET revient aussitôt dans la file
  // (état précédent rétabli en entier : la personne voit sa séance « en attente », elle part au retour du réseau tant
  // qu'elle ne réessaie pas d'annuler) ; l'écran affiche `errors.saveFailed`.
  if (!saved) {
    await queuePilot(findPilot(clientId));
    if (c && !c.server) await queueCopy(findCopy(c.clientId));
    throw new Error(OFFLINE_DISK_FULL);
  }
  return true;
}

// ─── Résultats de synchronisation ─────────────────────────────────────────────────────────────

function echoOf(result: StudyOfflineSyncResult, sentChangedAt: string): LocalServerEcho {
  return {
    syncedAt: new Date().toISOString(),
    syncedChangedAt: sentChangedAt,
    sessionId: result.sessionId,
    copyId: result.copyId,
    score: result.score,
    maxScore: result.maxScore,
    ignoredQuestionIds: result.ignoredQuestionIds ?? [],
    catchUpOpened: !!result.catchUpOpened,
    session: result.session,
  };
}

/**
 * ACCEPTED / DUPLICATE — recopie la séance et la copie du serveur, la note officielle (RG-HL-38 : elle remplace la
 * note provisoire) ; après un PILOT, la copie du pilote reçoit aussi la séance. Un refus antérieur est levé.
 */
export async function applySyncResult(clientId: string, result: StudyOfflineSyncResult, sentChangedAt: string): Promise<void> {
  await serial(async () => {
    const echo = echoOf(result, sentChangedAt);
    let changed = false;
    const pilots = snapshot.pilots.map((p) => {
      if (p.clientId !== clientId) return p;
      changed = true;
      return { ...p, sessionId: p.sessionId ?? result.sessionId, server: echo, rejected: null };
    });
    const pilot = pilots.find((p) => p.clientId === clientId);
    const pilotCopyId = pilot && result.sessionId ? pilotCopyOf(pilot, snapshot.copies)?.clientId : undefined;
    const copies = snapshot.copies.map((c) => {
      if (c.clientId === clientId) {
        changed = true;
        return { ...c, sessionId: c.sessionId ?? result.sessionId, server: echo, rejected: null };
      }
      if (c.clientId === pilotCopyId && !c.sessionId) {
        changed = true;
        return { ...c, sessionId: result.sessionId };
      }
      return c;
    });
    if (!changed) return;
    publish({ ...snapshot, pilots, copies });
    await persist();
  });
}

/** REJECTED — l'objet garde ses données et porte la raison jusqu'au retrait de « Non synchronisé ». */
export async function markRejected(clientId: string, failure: SendFailure): Promise<void> {
  await serial(async () => {
    const rejected: LocalRejection = { code: failure.code, message: failure.message, details: failure.details ?? null, at: new Date().toISOString() };
    let changed = false;
    const pilots = snapshot.pilots.map((p) => (p.clientId === clientId ? ((changed = true), { ...p, rejected }) : p));
    const copies = snapshot.copies.map((c) => (c.clientId === clientId ? ((changed = true), { ...c, rejected }) : c));
    if (!changed) return;
    publish({ ...snapshot, pilots, copies });
    await persist();
  });
}

// ─── Retrait d'un refus (« Non synchronisé ») ─────────────────────────────────────────────────

/** Refus effectivement vus dans la file : seul leur RETRAIT (et non un instant avant l'ajout) déclenche le ménage. */
const seenRejected = new Set<string>();

function reconcileDismissed(atLoad: boolean): void {
  const outbox = getOutboxSnapshot();
  if (!snapshot.ownerId || outbox.ownerId !== snapshot.ownerId) return;
  const inRejected = new Map(outbox.rejected.map((r) => [r.id, r]));
  const inPending = new Set(outbox.pending.map((p) => p.clientId));
  const dismissed: string[] = [];
  const unmarked: string[] = [];
  for (const o of [...snapshot.copies, ...snapshot.pilots]) {
    if (!o.rejected) {
      // Refus posé par la file elle-même (400 d'un élément seul) : l'objet porte aussi la raison.
      if (inRejected.has(o.clientId)) unmarked.push(o.clientId);
      continue;
    }
    if (inRejected.has(o.clientId)) {
      seenRejected.add(o.clientId);
    } else if ((seenRejected.has(o.clientId) || atLoad) && !inPending.has(o.clientId)) {
      dismissed.push(o.clientId);
    }
  }
  for (const id of unmarked) {
    const r = inRejected.get(id)!;
    // Revue OFF-1 (JP 07/12) : un refus ANTÉRIEUR à la dernière acceptation (objet corrigé puis accepté) n'est jamais
    // reposé sur l'objet ; la file le retire elle-même à l'acceptation (outbox.settle).
    const o = [...snapshot.copies, ...snapshot.pilots].find((x) => x.clientId === id);
    if (o?.server && Date.parse(o.server.syncedAt) >= Date.parse(r.rejectedAt)) continue;
    void markRejected(id, r.failure);
  }
  if (dismissed.length === 0) return;
  void serial(async () => {
    const gone = new Set(dismissed);
    dismissed.forEach((id) => seenRejected.delete(id));
    publish({
      ...snapshot,
      // Jamais accepté → supprimé ; déjà accepté une fois → le refus est seulement levé.
      copies: snapshot.copies
        .filter((c) => !(gone.has(c.clientId) && !c.server))
        .map((c) => (gone.has(c.clientId) ? { ...c, rejected: null } : c)),
      pilots: snapshot.pilots
        .filter((p) => !(gone.has(p.clientId) && !p.server))
        .map((p) => (gone.has(p.clientId) ? { ...p, rejected: null } : p)),
    });
    await persist();
  });
}

subscribeOutbox(() => reconcileDismissed(false));

// ─── Note officielle (RG-HL-38) ───────────────────────────────────────────────────────────────

/**
 * D-HL-03 / RG-HL-38 (JP 07/12, revue OFF-1) — la note du SERVEUR remplace la note provisoire seulement si l'écho est à
 * jour ET que la séance du serveur est corrigée (CORRECTION ou TERMINEE) : une copie acceptée sur une séance encore
 * REPONSES_OUVERTES n'est pas corrigée par le serveur (RG-HL-20) et son `score` y vaut 0 — un remplissage, jamais une
 * note. null → afficher la note provisoire.
 */
export function officialServerScore(c: LocalCopy): { score: number; maxScore: number | null } | null {
  if (!isUpToDate(c) || !c.server || c.server.score == null) return null;
  const status = c.server.session?.status;
  if (!status || status === 'REPONSES_OUVERTES') return null;
  return { score: c.server.score, maxScore: c.server.maxScore };
}

// ─── Couverture locale (§7.5.5) ───────────────────────────────────────────────────────────────

/** Questions de premier niveau d'une plage [premier, dernier] (numéros), dans l'ordre de la leçon. */
export function topLevelInRange(lesson: StudyOfflineLesson, first: string | null, last: string | null): StudyQuestionView[] {
  const firstOrder = orderOfTopNumber(lesson.questions, first) ?? -Infinity;
  const lastOrder = orderOfTopNumber(lesson.questions, last) ?? Infinity;
  return lesson.questions.filter((q) => !q.parentId && q.orderIndex >= firstOrder && q.orderIndex <= lastOrder);
}

/**
 * Couverture des séances locales du pilote d'une assemblée (correction commencée), tant que l'état téléchargé est
 * plus ancien que leur synchronisation : le dirigeant voit la leçon faite et la suite SANS réseau.
 */
export function localCoverage(unitId: string, stateSavedAt: string | null): { coveredQuestionKeys: Set<string> } {
  const keys = new Set<string>();
  const stateMs = stateSavedAt ? Date.parse(stateSavedAt) : 0;
  for (const p of snapshot.pilots) {
    if (p.unitId !== unitId || !p.correctionAt) continue;
    if (p.server && Date.parse(p.server.syncedAt) <= stateMs) continue;
    topLevelInRange(p.lesson, p.startQuestionNumber, p.lastQuestionNumber).forEach((q) =>
      keys.add(questionKey(p.lessonKey, q.number)),
    );
  }
  return { coveredQuestionKeys: keys };
}

/** Pastille « En cours » (§7.11) : une copie locale du jour en saisie ou en correction. */
export function hasLiveLocalCopy(local: StudyLocalSnapshot, now: Date = new Date()): boolean {
  const today = meetingDay(now);
  return local.copies.some((c) => c.meetingDate === today && (c.phase === 'ANSWERING' || c.phase === 'CORRECTING') && c.mode !== 'CATCH_UP');
}

// ─── Chargement, migration, cycle de vie du compte ────────────────────────────────────────────

/**
 * Purge (Q12) : écho à jour, aucun refus, créé il y a plus de 30 jours — ou copie restée vide (jamais mise en file)
 * de plus de 30 jours.
 */
function purgeable(o: LocalCopy | LocalPilotSession, now: number): boolean {
  if (o.rejected || now - Date.parse(o.createdAt) <= PURGE_AFTER_MS) return false;
  if (isUpToDate(o)) return true;
  const c = o as Partial<LocalCopy>;
  return !!c.answers && Object.keys(c.answers).length === 0 && !c.submitRequested && !o.server;
}

export async function loadStudyLocal(ownerId: string): Promise<void> {
  generation += 1;
  const myGen = generation;
  seenRejected.clear();
  let readFailed = false;
  await serial(async () => {
    // D-HL-40 (a) (JP 08/12, lot OFF-6 — RG-HL-51 étendue à OFF-1) : une PANNE de lecture n'est pas un magasin vide.
    // Le magasin reste NON chargé (rien publié, aucune réécriture) ; `ensureStudyLocalLoaded` retentera, et d'ici là le
    // gestionnaire de file répond `retry` (`OFFLINE_DISK_READ`), jamais `done`.
    let env: { value?: { copies?: LocalCopy[]; pilots?: LocalPilotSession[] } } | null;
    try {
      env = await readOwnedStrict<{ copies?: LocalCopy[]; pilots?: LocalPilotSession[] }>(ownerId, RESOURCE);
    } catch {
      readFailed = true;
      return;
    }
    if (myGen !== generation) return;
    const now = Date.now();
    const copies = (env?.value?.copies ?? []).filter((c) => c && c.clientId && !purgeable(c, now));
    const pilots = (env?.value?.pilots ?? []).filter((p) => p && p.clientId && !purgeable(p, now));
    const purged =
      copies.length !== (env?.value?.copies ?? []).length || pilots.length !== (env?.value?.pilots ?? []).length;
    publish({ ownerId, copies, pilots, writeFailedAt: null });
    if (purged) await persist();
  });
  if (readFailed || myGen !== generation) return;
  reconcileDismissed(true);
  await refreshMaskedLessons(getStudyPackage().content);
  if (myGen !== generation) return;
  await requeueUnsent();
}

/**
 * Revue OFF-1 (JP 07/12) — RÉPARATION de la file à la prise de possession (appelée après `claimOutbox`) : toute copie
 * envoyable et toute séance du pilote ni à jour (écho du serveur) ni refusée, absente de la file, y est remise.
 * `study.local` fait foi : l'écriture de la file a pu manquer (téléphone éteint entre les deux écritures, déconnexion,
 * disque plein). Le rejeu est idempotent côté serveur (reçu par clientId, RG-HL-06).
 */
async function requeueUnsent(): Promise<void> {
  const outbox = getOutboxSnapshot();
  if (!snapshot.ownerId || outbox.ownerId !== snapshot.ownerId) return;
  const queued = new Set(outbox.pending.map((p) => p.clientId));
  const refused = new Set(outbox.rejected.map((r) => r.id));
  for (const c of snapshot.copies) {
    if (queued.has(c.clientId) || refused.has(c.clientId) || c.rejected || isUpToDate(c)) continue;
    await queueCopy(c);
  }
  for (const p of snapshot.pilots) {
    if (queued.has(p.clientId) || refused.has(p.clientId) || p.rejected || isUpToDate(p)) continue;
    await queuePilot(p);
  }
}

/**
 * Revue OFF-1 (JP 07/12) — un instantané masqué (`lessonMasked`, tiré d'un détail de séance) est remplacé par la leçon du
 * contenu téléchargé de même chapitre (mêmes ids de questions : les réponses restent attachées). Rien n'est remis en
 * file : ce qui part (réponses, horodatages) ne change pas.
 */
async function refreshMaskedLessons(content: StudyOfflineContent | null): Promise<void> {
  if (!content || !snapshot.copies.some((c) => c.lessonMasked || !c.lesson)) return;
  await serial(async () => {
    let changed = false;
    const copies = snapshot.copies.map((c) => {
      if (!(c.lessonMasked || !c.lesson) || !c.chapterId) return c;
      const found = lessonByChapter(content, c.chapterId);
      if (!found) return c;
      changed = true;
      return {
        ...c,
        lesson: found.lesson,
        lessonMasked: false,
        lessonKey: c.lessonKey ?? found.lesson.lessonKey,
        labels: c.labels.moduleName ? c.labels : { ...c.labels, moduleName: found.unit.name },
      };
    });
    if (!changed) return;
    publish({ ...snapshot, copies });
    await persist();
  });
}

/**
 * Revue OFF-1 (JP 07/12) — RG-HL-38 : une copie acceptée pendant que la séance du serveur était encore REPONSES_OUVERTES
 * n'a pas de note officielle ({@link officialServerScore}). Quand un état téléchargé APRÈS cet écho montre que la
 * séance n'est plus la séance en cours de l'assemblée (corrigée, terminée ou annulée), la copie est renvoyée telle
 * quelle : le serveur répond DUPLICATE avec la note du moment (ou SESSION_DELETED, visible dans « Non synchronisé »).
 * Au plus un renvoi par état téléchargé (le nouvel écho est plus récent que l'état).
 */
async function refreshOpenEchoes(state: StudyOfflineState | null, stateSavedAt: string | null): Promise<void> {
  if (!state || !stateSavedAt) return;
  const outbox = getOutboxSnapshot();
  if (!snapshot.ownerId || outbox.ownerId !== snapshot.ownerId) return;
  const queued = new Set(outbox.pending.map((p) => p.clientId));
  const stateMs = Date.parse(stateSavedAt);
  for (const c of snapshot.copies) {
    const echo = c.server;
    if (!echo?.sessionId || echo.session?.status !== 'REPONSES_OUVERTES') continue;
    if (c.mode === 'CATCH_UP' || c.rejected || !isUpToDate(c) || queued.has(c.clientId)) continue;
    if (Date.parse(echo.syncedAt) >= stateMs) continue;
    const a = stateAssembly(state, c.unitId);
    if (!a || a.currentSession?.id === echo.sessionId) continue;
    await queueCopy(c);
  }
}

let lastPackageContent: StudyOfflineContent | null = null;
let lastPackageState: StudyOfflineState | null = null;
subscribeStudyPackage(() => {
  const pkg = getStudyPackage();
  if (pkg.ownerId !== snapshot.ownerId) return;
  if (pkg.content !== lastPackageContent) {
    lastPackageContent = pkg.content;
    void refreshMaskedLessons(pkg.content);
  }
  if (pkg.state !== lastPackageState) {
    lastPackageState = pkg.state;
    void refreshOpenEchoes(pkg.state, pkg.stateSavedAt);
  }
});

/**
 * D-HL-40 (a) (JP 08/12) — pour les gestionnaires de file : vrai si le magasin est chargé pour `ownerId` ; faux si un
 * autre compte l'est (jamais mélangé) ; sinon (lecture du disque en panne au chargement) relance `loadStudyLocal` —
 * une à la fois, seulement pour le propriétaire courant du téléphone — puis la migration des brouillons.
 */
let ensuring: Promise<void> | null = null;
export async function ensureStudyLocalLoaded(ownerId: string): Promise<boolean> {
  if (snapshot.ownerId === ownerId) return true;
  if (snapshot.ownerId !== null || currentOfflineOwner() !== ownerId) return false;
  // D-HL-40 (a) (JP 08/12, étape F) : après une libération de session (`releaseOffline`), `currentOfflineOwner()` ne
  // change pas mais l'`ownedStore` est suspendu — sa lecture renverrait « absent » et le magasin serait publié VIDE.
  // On ne recharge donc que si la file appartient bien à ce compte (prise de possession faite) ; sinon `retry`.
  if (getOutboxSnapshot().ownerId !== ownerId) return false;
  if (!ensuring) {
    ensuring = (async () => {
      try {
        await loadStudyLocal(ownerId);
        if (snapshot.ownerId === ownerId) await migrateStudyDrafts(ownerId);
      } catch {
        // Retenté au prochain envoi.
      }
    })().finally(() => {
      ensuring = null;
    });
  }
  await ensuring;
  return snapshot.ownerId === ownerId;
}

export function releaseStudyLocal(): void {
  generation += 1;
  seenRejected.clear();
  if (writeFailedTimer) clearTimeout(writeFailedTimer);
  writeFailedTimer = null;
  if (writeFailedVisible) setWriteFailedVisible(false);
  publish(EMPTY);
}

/** Leçon reconstruite depuis un détail de séance (brouillon migré, ou contenu local sans la leçon). */
export function lessonFromDetail(detail: StudySessionDetail): StudyOfflineLesson {
  const s = detail.session;
  const questions = detail.questions;
  return {
    chapterId: s.chapterId,
    lessonKey: s.moduleCode ? `code:${s.moduleCode}#${s.lessonNumber}` : `chapter:${s.chapterId}`,
    number: s.lessonNumber,
    title: s.lessonTitle ?? '',
    portion: detail.lessonPortion,
    partNumber: null,
    orderIndex: 0,
    questionCount: s.questionCount ?? questions.length,
    maxScore: s.maxScore,
    topLevelNumbers: questions.filter((q) => !q.parentId).map((q) => q.number),
    leaderNotes: null,
    memberActions: detail.memberActions ?? null,
    questions,
  };
}

interface LegacyDraft {
  answers?: Record<string, { questionId: string; valueText: string | null; valueOptions: string[] | null; done: boolean | null; answeredAt: string }>;
  pending?: string[];
  session?: StudySessionDetail | null;
}

/**
 * §7.7 — migre les brouillons D-ETU-11 (`shephr.studyDraft.v1.{ownerId}.{sessionId}`) en copies locales, met en file
 * ceux qui avaient des saisies non accusées, puis supprime la clé (idempotent : une clé migrée n'existe plus).
 */
export async function migrateStudyDrafts(ownerId: string): Promise<void> {
  let keys: readonly string[];
  try {
    keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(`${DRAFT_PREFIX}.${ownerId}.`));
  } catch {
    return;
  }
  for (const key of keys) {
    if (snapshot.ownerId !== ownerId) return;
    const sessionId = key.slice(`${DRAFT_PREFIX}.${ownerId}.`.length);
    let draft: LegacyDraft | null = null;
    try {
      const raw = await AsyncStorage.getItem(key);
      draft = raw ? (JSON.parse(raw) as LegacyDraft) : null;
    } catch {
      draft = null;
    }
    const answersIn = draft && draft.answers && typeof draft.answers === 'object' ? draft.answers : {};
    const pending = draft && Array.isArray(draft.pending) ? draft.pending : [];
    const detail =
      draft?.session && typeof draft.session === 'object' && draft.session.session && Array.isArray(draft.session.questions)
        ? draft.session
        : null;
    const created = await serial(async (): Promise<{ copy: LocalCopy | null; saved: boolean }> => {
      if (snapshot.ownerId !== ownerId) return { copy: null, saved: false };
      // Déjà migrée (lancement précédent dont la suppression de clé a échoué) : la clé peut partir.
      if (snapshot.copies.some((c) => c.sessionId === sessionId)) return { copy: null, saved: true };
      const now = new Date().toISOString();
      const s = detail?.session ?? null;
      const fromContent = s ? lessonByChapter(getStudyPackage().content, s.chapterId) : null;
      const lesson = fromContent?.lesson ?? (detail ? lessonFromDetail(detail) : null);
      const numberOf = (qid: string) => lesson?.questions.find((q) => q.id === qid)?.number ?? '';
      const answers: Record<string, LocalAnswer> = {};
      for (const a of Object.values(answersIn)) {
        if (!a || !a.questionId) continue;
        answers[a.questionId] = {
          questionId: a.questionId,
          questionNumber: numberOf(a.questionId),
          valueText: a.valueText ?? null,
          valueOptions: a.valueOptions ?? null,
          done: a.done ?? null,
          answeredAt: a.answeredAt ?? now,
          verdict: null,
          reviewedAt: null,
        };
      }
      const changedAt = now;
      // Revue OFF-1 (JP 07/12) : un brouillon dont rien n'est en attente (`pending` vide) est déjà sur le serveur —
      // écho posé « à jour » (sinon la copie resterait « enregistrée sur le téléphone » et jamais purgée). Il n'est pas
      // renvoyé : un rattrapage rejoué sur une copie APP serait refusé à tort.
      const acknowledged = pending.length === 0 && Object.keys(answers).length > 0;
      const copy: LocalCopy = {
        clientId: newEventClientId(),
        ownerId,
        mode: s?.status === 'TERMINEE' ? 'CATCH_UP' : 'SESSION',
        unitId: s?.unitId ?? null,
        chapterId: s?.chapterId ?? null,
        lessonKey: fromContent?.lesson.lessonKey ?? null,
        meetingDate: s ? (s.meetingDate ?? meetingDay(new Date(s.openedAt))) : null,
        sessionId,
        firstQuestionNumber: s?.firstQuestionNumber ?? null,
        lastQuestionNumber: s?.lastQuestionNumber ?? null,
        phase: 'ANSWERING',
        correctionStartedAt: null,
        submitRequested: false,
        answers,
        lesson,
        lessonMasked: !fromContent && !!lesson,
        labels: {
          unitName: s?.unitName ?? '',
          moduleName: s?.moduleName ?? '',
          lessonNumber: s?.lessonNumber ?? 0,
          lessonTitle: s?.lessonTitle ?? '',
        },
        createdAt: now,
        changedAt,
        server: acknowledged
          ? {
              syncedAt: now,
              syncedChangedAt: changedAt,
              sessionId,
              copyId: null,
              score: null,
              maxScore: null,
              ignoredQuestionIds: [],
              catchUpOpened: false,
              session: s,
            }
          : null,
        rejected: null,
      };
      publish({ ...snapshot, copies: [...snapshot.copies, copy] });
      return { copy, saved: await persist() };
    });
    if (created.copy && pending.length > 0) await queueCopy(created.copy);
    // Revue OFF-1 (JP 07/12) : la clé historique n'est supprimée que si la copie est ÉCRITE sur le disque (disque
    // plein : elle reste, et la migration sera retentée au prochain lancement — la copie en mémoire évite un doublon).
    if (!created.saved) continue;
    try {
      await AsyncStorage.removeItem(key);
    } catch {
      // La clé sera migrée au prochain lancement (la copie existe déjà : pas de doublon).
    }
  }
}

// D-HL (JP 07/12) — prise de possession d'un compte : paquet, enregistrements locaux, migration du brouillon.
registerOfflineAccountHooks({
  async claim(ownerId) {
    await loadStudyPackage(ownerId);
    await loadStudyLocal(ownerId);
    await migrateStudyDrafts(ownerId);
  },
  release() {
    releaseStudyPackage();
    releaseStudyLocal();
  },
});
