import { useSyncExternalStore } from 'react';
import { readOwned, writeOwned } from '@/services/offline/ownedStore';
import { isTransportFailure, reportTransport } from '@/services/offline/network';

/**
 * D-HL-11 / D-HL-12 (JP 07/12, lot OFF-0) — FILE D'ÉCRITURES GÉNÉRIQUE du socle hors ligne (contrat 07_12_2026/02
 * §3.5). Elle reprend les garanties d'`eventQueue` (lot E6), qui reste inchangée jusqu'à OFF-2 :
 * <ul>
 *   <li>mutations SÉRIALISÉES et persistées avant de résoudre (ressource `outbox` de l'`ownedStore`) ;</li>
 *   <li>une file par COMPTE : {@link claimOutbox} recharge celle du même compte (une session expirée ne perd rien),
 *       et l'`ownedStore` a déjà purgé celle d'un autre ; {@link releaseOutbox} (synchrone, génération + 1) arrête un
 *       vidage avant l'envoi suivant ;</li>
 *   <li>jeton du PROPRIÉTAIRE épinglé sur chaque envoi : jamais sous l'identité d'un autre ;</li>
 *   <li>RG-HL-33 : un 401 ne perd RIEN — il arrête le vidage et marque « session expirée ». Seul un refus définitif
 *       (`reject`, ou 400 d'un élément seul) sort un élément, vers « Non synchronisé » avec sa raison : jamais de
 *       perte silencieuse ;</li>
 *   <li>RG-HL-32 : la file NE STOCKE PAS le corps. Le gestionnaire du genre le construit au moment de l'envoi depuis
 *       l'objet local : l'état envoyé est toujours COMPLET, et une modification pendant un envoi provoque un nouvel
 *       envoi (coalescence par `clientId`, `changedAt` / `sentChangedAt`).</li>
 * </ul>
 *
 * <p>POINT D'ENREGISTREMENT des modules : chaque module (Bertoua en OFF-1, puis OFF-2…) déclare ses genres et son
 * envoi par {@link registerOutboxHandler}, et met ses objets en file par {@link touchOutbox}.
 */

/**
 * Genres connus. D-HL-15 (JP 07/12, avenant A1, contrat 07_12_2026/04 §2.1) : les genres des lots OFF-2..5 sont
 * déclarés d'avance (noms figés, aucun autre).
 */
export type OutboxKind =
  | 'study.pilot' | 'study.copy' | 'study.catchUp'
  | 'events.create' | 'events.op'                              // OFF-2
  | 'assembly.guest' | 'assembly.meeting'                      // OFF-3
  | 'goals.pledge' | 'goals.progress' | 'goals.submit'         // OFF-4
  | 'care.note' | 'care.status' | 'teaching.progress';         // OFF-5

export interface SendFailure {
  /** null = pas de réponse. */
  status: number | null;
  /** `ApiError.error`, ou code d'un résultat d'élément. */
  code: string | null;
  message: string | null;
  details?: Record<string, unknown> | null;
}

/** Libellé d'affichage, calculé à la mise en file : lisible hors ligne même si le contenu change. */
export interface OutboxSummary {
  /** Ex. 'offline.kinds.studyCopy'. */
  titleKey: string;
  params: Record<string, string | number>;
}

export interface OutboxItem {
  /** UUID v4 de l'objet local (`newEventClientId`). */
  clientId: string;
  kind: OutboxKind;
  ownerId: string;
  /** Première mise en file (ISO). */
  queuedAt: string;
  /** Dernière modification de l'objet local (ISO, strictement croissante). */
  changedAt: string;
  /** `changedAt` de l'état envoyé lors du dernier envoi accepté. */
  sentChangedAt: string | null;
  /** Essais RETRY consécutifs. */
  attempts: number;
  /** Pas d'envoi avant (essais espacés). */
  nextAttemptAt: string | null;
  /** Pourquoi il attend encore (affiché dans « Synchronisation »). */
  lastFailure: SendFailure | null;
  summary: OutboxSummary;
}

export interface RejectedItem {
  /** `clientId`, ou `${clientId}:answers` / `${clientId}:paper` pour un refus partiel. */
  id: string;
  clientId: string;
  kind: OutboxKind | 'study.answers' | 'study.paperCopies' | 'events.values' | 'assembly.meetingGuests';
  rejectedAt: string;
  failure: SendFailure;
  summary: OutboxSummary;
  /** Détail affichable d'un refus partiel : numéros de question ou noms de personnes, avec leur code. */
  lines?: { label: string; code: string }[];
}

export interface OutboxSnapshot {
  ownerId: string | null;
  pending: OutboxItem[];
  rejected: RejectedItem[];
  syncing: boolean;
  /** Dernier envoi (ou téléchargement) arrêté par un jeton refusé : 401, ou 403 sans code d'API ({@link isSessionRefusal}). */
  sessionExpired: boolean;
  lastFlushAt: string | null;
}

export interface OutboxOutcome {
  clientId: string;
  outcome: 'done' | 'reject' | 'retry';
  /** Obligatoire pour reject / retry. */
  failure?: SendFailure;
  /** Refus partiels à ajouter à « Non synchronisé » (outcome done). */
  partial?: RejectedItem[];
}

export interface OutboxHandler {
  kinds: OutboxKind[];
  /** Rang d'envoi d'un genre (plus petit d'abord) — RG-HL-32. */
  order(kind: OutboxKind): number;
  /** 5 pour l'étude. */
  maxBatch: number;
  /**
   * Envoie un lot avec le jeton épinglé `token` (en-tête `Authorization` explicite, délai `SYNC_TIMEOUT_MS`) ; lève
   * l'erreur axios pour un échec de TRANSPORT ou HTTP global (§3.5.3). Un objet local disparu donne `done` sans
   * envoi.
   */
  send(items: OutboxItem[], token: string): Promise<OutboxOutcome[]>;
}

const RESOURCE = 'outbox';
const RETRY_BASE_MS = 15_000;
const RETRY_MAX_MS = 5 * 60_000;

interface StoredOutbox {
  pending: OutboxItem[];
  rejected: RejectedItem[];
}

// ─── État ─────────────────────────────────────────────────────────────────────────────────────

const handlers = new Map<OutboxKind, OutboxHandler>();

let snapshot: OutboxSnapshot = {
  ownerId: null,
  pending: [],
  rejected: [],
  syncing: false,
  sessionExpired: false,
  lastFlushAt: null,
};
const listeners = new Set<() => void>();

function publish(patch: Partial<OutboxSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((l) => l());
}

/** Mutations sérialisées ; les appels réseau se font HORS de cette chaîne (comme `eventQueue`). */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(task, task);
  chain = run.catch(() => undefined);
  return run;
}

/** Jeton de la session propriétaire (jamais dans le snapshot lu par les écrans). */
let ownerToken: string | null = null;
/** Génération de session : incrémentée à chaque {@link releaseOutbox}. */
let generation = 0;
/** Dernière réclamation : un vidage ou une mise en file l'attend. */
let claiming: Promise<void> = Promise.resolve();
/** `clientId` des éléments dont un envoi est en vol. */
const inFlight = new Set<string>();

type TouchListener = () => void;
const touchListeners = new Set<TouchListener>();

/** Écrit la file. L'état est CAPTURÉ avant la première attente. */
async function persist(): Promise<void> {
  const ownerId = snapshot.ownerId;
  if (!ownerId) return;
  const stored: StoredOutbox = { pending: snapshot.pending, rejected: snapshot.rejected };
  // `false` (disque plein) : la file reste en mémoire pour la session ; le prochain changement retentera.
  await writeOwned<StoredOutbox>(ownerId, RESOURCE, stored);
}

function isStored(v: unknown): v is StoredOutbox {
  const o = v as Partial<StoredOutbox> | null;
  return !!o && Array.isArray(o.pending) && Array.isArray(o.rejected);
}

/** Horodatage strictement postérieur à `previous` : deux modifications dans la même milliseconde restent distinctes. */
function nextStamp(previous: string | null): string {
  let t = Date.now();
  const prev = previous ? Date.parse(previous) : NaN;
  if (!Number.isNaN(prev) && t <= prev) t = prev + 1;
  return new Date(t).toISOString();
}

// ─── API ──────────────────────────────────────────────────────────────────────────────────────

/** Enregistre le gestionnaire d'un module (ses genres, son rang, son envoi par lots). */
export function registerOutboxHandler(handler: OutboxHandler): void {
  handler.kinds.forEach((k) => handlers.set(k, handler));
}

/**
 * Lie la file au compte connecté (appelé par `claimOffline`, après `claimOfflineOwner`). Même compte : la file est
 * gardée, seul le jeton change. Autre compte : sa propre file est chargée (celle du précédent a été purgée par la prise
 * de possession de l'`ownedStore`).
 */
export function claimOutbox(ownerId: string, token: string): Promise<void> {
  const claimedAt = generation;
  claiming = serial(async () => {
    if (generation !== claimedAt) return;
    if (snapshot.ownerId === ownerId) {
      if (ownerToken !== token) publish({ sessionExpired: false });
      ownerToken = token;
      return;
    }
    const env = await readOwned<StoredOutbox>(ownerId, RESOURCE);
    if (generation !== claimedAt) return;
    ownerToken = token;
    const stored = env && isStored(env.value) ? env.value : { pending: [], rejected: [] };
    publish({
      ownerId,
      pending: stored.pending.filter((p) => p.ownerId === ownerId),
      rejected: stored.rejected,
      sessionExpired: false,
      lastFlushAt: null,
    });
  });
  return claiming;
}

/**
 * Détache la file de la session qui se termine. Synchrone, AVANT de poser un nouveau jeton et à la déconnexion. Seule
 * la mémoire est vidée : la file stockée reste à son propriétaire (D-HL-12).
 */
export function releaseOutbox(): void {
  generation += 1;
  ownerToken = null;
  inFlight.clear();
  publish({ ownerId: null, pending: [], rejected: [], syncing: false, sessionExpired: false, lastFlushAt: null });
}

/**
 * Met en file, ou marque modifié (coalescence par `clientId`) ; déclenche `runSync('write')` (anti-rebond 1,5 s,
 * porté par l'orchestrateur). Rejette (`OUTBOX_NO_OWNER`) sans compte réclamé : jamais d'abandon silencieux.
 */
export async function touchOutbox(input: { clientId: string; kind: OutboxKind; summary: OutboxSummary }): Promise<void> {
  await claiming;
  await serial(async () => {
    const ownerId = snapshot.ownerId;
    if (!ownerId) throw new Error('OUTBOX_NO_OWNER');
    const existing = snapshot.pending.find((p) => p.clientId === input.clientId);
    if (existing) {
      const changedAt = nextStamp(existing.changedAt);
      publish({
        pending: snapshot.pending.map((p) =>
          p.clientId === input.clientId ? { ...p, changedAt, summary: input.summary } : p,
        ),
      });
    } else {
      const now = nextStamp(null);
      const item: OutboxItem = {
        clientId: input.clientId,
        kind: input.kind,
        ownerId,
        queuedAt: now,
        changedAt: now,
        sentChangedAt: null,
        attempts: 0,
        nextAttemptAt: null,
        lastFailure: null,
        summary: input.summary,
      };
      publish({ pending: [...snapshot.pending, item] });
    }
    await persist();
  });
  touchListeners.forEach((l) => l());
}

/**
 * Retire un élément JAMAIS accepté (annulation locale). `false` si un envoi est en vol, ou si le serveur a déjà
 * accepté une version de l'objet (`sentChangedAt` posé : l'annuler demande le réseau). `true` s'il est retiré, ou
 * s'il n'est pas (ou plus) en file.
 */
export async function removeFromOutbox(clientId: string): Promise<boolean> {
  await claiming;
  return serial(async () => {
    if (inFlight.has(clientId)) return false;
    const item = snapshot.pending.find((p) => p.clientId === clientId);
    if (!item) return true;
    if (item.sentChangedAt !== null) return false;
    publish({ pending: snapshot.pending.filter((p) => p.clientId !== clientId) });
    await persist();
    return true;
  });
}

/**
 * D-HL-15 (JP 07/12, avenant A1) — ajoute des refus déjà constatés (migration d'une ancienne file) ; un refus de même
 * `id` est remplacé. Sérialisée et persistée avant de résoudre ; rejette (`OUTBOX_NO_OWNER`) sans compte.
 */
export async function importRejected(items: RejectedItem[]): Promise<void> {
  await claiming;
  return serial(async () => {
    if (!snapshot.ownerId) throw new Error('OUTBOX_NO_OWNER');
    if (items.length === 0) return;
    const ids = new Set(items.map((r) => r.id));
    publish({ rejected: [...snapshot.rejected.filter((r) => !ids.has(r.id)), ...items] });
    await persist();
  });
}

/** Retire un refus que la personne a lu (« Non synchronisé »). */
export async function dismissRejected(id: string): Promise<void> {
  await claiming;
  return serial(async () => {
    publish({ rejected: snapshot.rejected.filter((r) => r.id !== id) });
    await persist();
  });
}

export function getOutboxSnapshot(): OutboxSnapshot {
  return snapshot;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** La file, à jour en direct (useSyncExternalStore). */
export function useOutbox(): OutboxSnapshot {
  return useSyncExternalStore(subscribe, getOutboxSnapshot, getOutboxSnapshot);
}

/** Abonnement au changement d'état de la file (statut global, orchestrateur). */
export function subscribeOutbox(listener: () => void): () => void {
  return subscribe(listener);
}

/** Prévenu après chaque {@link touchOutbox} : l'orchestrateur y accroche `runSync('write')` (anti-rebond 1,5 s). */
export function onOutboxTouched(listener: TouchListener): () => void {
  touchListeners.add(listener);
  return () => {
    touchListeners.delete(listener);
  };
}

/** Instant (ms) du prochain élément en attente d'un nouvel essai, null s'il n'y en a pas. */
export function nextOutboxAttemptAt(): number | null {
  const times = snapshot.pending
    .map((p) => (p.nextAttemptAt ? Date.parse(p.nextAttemptAt) : NaN))
    .filter((t) => !Number.isNaN(t));
  return times.length > 0 ? Math.min(...times) : null;
}

// ─── Vidage ───────────────────────────────────────────────────────────────────────────────────

/** Échec d'une requête : statut, code `ApiError.error`, message, détails. */
export function toSendFailure(e: unknown): SendFailure {
  const res = (e as { response?: { status?: number; data?: Record<string, unknown> } } | null)?.response;
  if (!res) return { status: null, code: null, message: null, details: null };
  const data = (res.data && typeof res.data === 'object' ? res.data : {}) as Record<string, unknown>;
  const code = typeof data.error === 'string' ? data.error : typeof data.code === 'string' ? data.code : null;
  const details = data.details && typeof data.details === 'object' ? (data.details as Record<string, unknown>) : null;
  return {
    status: typeof res.status === 'number' ? res.status : null,
    code,
    message: typeof data.message === 'string' ? data.message : null,
    details,
  };
}

/**
 * JP 29/12 (contrat 29_12_2026/02 §10.2) — jeton refusé (mot de passe réinitialisé, compte désactivé, jeton périmé) :
 * 401, ou 403 SANS code d'API, forme réelle d'un jeton refusé par ce serveur. Rien n'est jamais retiré de la file pour
 * cela : il faut se reconnecter avec le même compte.
 */
export function isSessionRefusal(f: Pick<SendFailure, 'status' | 'code'>): boolean {
  return f.status === 401 || (f.status === 403 && !(f.code && /^[A-Z][A-Z0-9_]*$/.test(f.code)));
}

/** L'orchestrateur a vu un téléchargement refusé (ou accepté) pour le jeton : même drapeau que la file. */
export function reportSession(expired: boolean): void {
  if (snapshot.ownerId && snapshot.sessionExpired !== expired) publish({ sessionExpired: expired });
}

let flushing: Promise<'idle' | 'done' | 'stopped'> | null = null;

/**
 * Vide la file (§3.5.3). Un seul vidage à la fois (un second appel reçoit la même promesse). `idle` : rien à
 * envoyer ; `done` : tous les envois tentés ont reçu une réponse ; `stopped` : arrêt sur un échec global (transport,
 * 401, 403, 404 de route, 429, 5xx) ou changement de session.
 */
export function flushOutbox(): Promise<'idle' | 'done' | 'stopped'> {
  if (flushing) return flushing;
  flushing = runFlush().finally(() => {
    flushing = null;
  });
  return flushing;
}

async function runFlush(): Promise<'idle' | 'done' | 'stopped'> {
  await claiming;
  const startedAt = generation;
  const ownerId = snapshot.ownerId;
  const token = ownerToken;
  if (!ownerId || !token) return 'idle';
  const stillOurs = () => generation === startedAt && snapshot.ownerId === ownerId;

  /** `changedAt` déjà tenté dans CE vidage : un élément ne repart que s'il a changé depuis. */
  const tried = new Map<string, string>();
  /** Éléments à renvoyer un par un (400 sur un lot). */
  const singles = new Set<string>();
  let sentSomething = false;

  const eligible = (): OutboxItem[] => {
    const now = Date.now();
    return snapshot.pending
      .filter(
        (p) =>
          handlers.has(p.kind) &&
          p.sentChangedAt !== p.changedAt &&
          tried.get(p.clientId) !== p.changedAt &&
          (!p.nextAttemptAt || Date.parse(p.nextAttemptAt) <= now),
      )
      .sort((a, b) => {
        const oa = handlers.get(a.kind)!.order(a.kind);
        const ob = handlers.get(b.kind)!.order(b.kind);
        return oa !== ob ? oa - ob : a.queuedAt.localeCompare(b.queuedAt);
      });
  };

  publish({ syncing: true });
  try {
    for (;;) {
      if (!stillOurs()) return 'stopped';
      const list = eligible();
      if (list.length === 0) break;
      const handler = handlers.get(list[0].kind)!;
      const batch: OutboxItem[] = [];
      for (const item of list) {
        if (handlers.get(item.kind) !== handler) break;
        if (singles.has(item.clientId) && batch.length > 0) break;
        batch.push(item);
        if (singles.has(item.clientId) || batch.length >= Math.max(1, handler.maxBatch)) break;
      }
      const captured = new Map(batch.map((i) => [i.clientId, i.changedAt]));
      batch.forEach((i) => {
        tried.set(i.clientId, i.changedAt);
        inFlight.add(i.clientId);
      });

      let outcomes: OutboxOutcome[];
      try {
        outcomes = await handler.send(batch, token);
      } catch (e) {
        batch.forEach((i) => inFlight.delete(i.clientId));
        const failure = toSendFailure(e);
        if (isTransportFailure(e) || failure.status === null) {
          reportTransport(false);
          await noteFailure(batch, failure, stillOurs);
          return 'stopped';
        }
        reportTransport(true);
        if (failure.status === 400 && batch.length > 1) {
          // Lot illisible : chaque élément repart seul, pour isoler celui qui pose problème.
          batch.forEach((i) => {
            singles.add(i.clientId);
            tried.delete(i.clientId);
          });
          continue;
        }
        if (failure.status === 400) {
          await settle(
            [{ clientId: batch[0].clientId, outcome: 'reject', failure: { ...failure, code: failure.code ?? 'INVALID_REQUEST' } }],
            captured,
            stillOurs,
          );
          continue;
        }
        if (isSessionRefusal(failure) && stillOurs()) publish({ sessionExpired: true });
        await noteFailure(batch, failure, stillOurs);
        return 'stopped';
      }
      batch.forEach((i) => inFlight.delete(i.clientId));
      reportTransport(true);
      sentSomething = true;
      // Un élément du lot sans résultat : gardé, rejoué plus tard (en cas de doute, l'élément reste).
      const byId = new Map(outcomes.map((o) => [o.clientId, o]));
      const complete = batch.map(
        (i) =>
          byId.get(i.clientId) ?? {
            clientId: i.clientId,
            outcome: 'retry' as const,
            failure: { status: null, code: null, message: null },
          },
      );
      await settle(complete, captured, stillOurs);
    }
    if (stillOurs()) {
      publish({
        lastFlushAt: new Date().toISOString(),
        ...(sentSomething ? { sessionExpired: false } : {}),
      });
    }
    return sentSomething || tried.size > 0 ? 'done' : 'idle';
  } finally {
    if (generation === startedAt) publish({ syncing: false });
  }
}

/** Échec global : la raison est notée sur les éléments du lot, rien n'est retiré. */
function noteFailure(batch: OutboxItem[], failure: SendFailure, stillOurs: () => boolean): Promise<void> {
  const ids = new Set(batch.map((i) => i.clientId));
  return serial(async () => {
    if (!stillOurs()) return;
    publish({ pending: snapshot.pending.map((p) => (ids.has(p.clientId) ? { ...p, lastFailure: failure } : p)) });
    await persist();
  });
}

/** Applique les issues d'un lot (§3.5.3, point 5). */
function settle(
  outcomes: OutboxOutcome[],
  captured: Map<string, string>,
  stillOurs: () => boolean,
): Promise<void> {
  return serial(async () => {
    if (!stillOurs()) return;
    let pending = snapshot.pending;
    let rejected = snapshot.rejected;
    const now = new Date();
    const addRejected = (r: RejectedItem) => {
      // Un refus de même `id` est remplacé (un refus partiel renvoyé après correction, par exemple).
      rejected = [...rejected.filter((x) => x.id !== r.id), r];
    };
    for (const o of outcomes) {
      const item = pending.find((p) => p.clientId === o.clientId);
      if (!item) continue;
      const sentAt = captured.get(o.clientId) ?? item.changedAt;
      if (o.outcome === 'done') {
        // Revue OFF-1 (JP 07/12) : l'objet est accepté — ses refus antérieurs (le sien et ses refus partiels) ne
        // valent plus ; les refus partiels de CET envoi sont ajoutés juste après.
        rejected = rejected.filter((x) => x.clientId !== o.clientId);
        if (item.changedAt === sentAt) {
          pending = pending.filter((p) => p.clientId !== o.clientId);
        } else {
          // Modifié pendant l'envoi : reste en file et repart au tour suivant.
          pending = pending.map((p) =>
            p.clientId === o.clientId
              ? { ...p, sentChangedAt: sentAt, attempts: 0, nextAttemptAt: null, lastFailure: null }
              : p,
          );
        }
        o.partial?.forEach(addRejected);
      } else if (o.outcome === 'reject') {
        pending = pending.filter((p) => p.clientId !== o.clientId);
        addRejected({
          id: item.clientId,
          clientId: item.clientId,
          kind: item.kind,
          rejectedAt: now.toISOString(),
          failure: o.failure ?? { status: null, code: null, message: null },
          summary: item.summary,
        });
      } else {
        const attempts = item.attempts + 1;
        const delay = Math.min(RETRY_BASE_MS * 2 ** (attempts - 1), RETRY_MAX_MS);
        pending = pending.map((p) =>
          p.clientId === o.clientId
            ? {
                ...p,
                attempts,
                nextAttemptAt: new Date(now.getTime() + delay).toISOString(),
                lastFailure: o.failure ?? null,
              }
            : p,
        );
      }
    }
    publish({ pending, rejected });
    await persist();
  });
}
