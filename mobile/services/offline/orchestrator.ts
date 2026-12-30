import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { META_RESOURCE, readOwned, writeOwned } from '@/services/offline/ownedStore';
import { getNetworkSnapshot, isTransportFailure, reportTransport } from '@/services/offline/network';
import {
  flushOutbox,
  getOutboxSnapshot,
  isSessionRefusal,
  nextOutboxAttemptAt,
  onOutboxTouched,
  reportSession,
  toSendFailure,
} from '@/services/offline/outbox';

/**
 * D-HL-11 (JP 07/12, lot OFF-0) — ORCHESTRATEUR du socle hors ligne (contrat 07_12_2026/02 §3.6).
 *
 * <p>Un passage = les ENVOIS d'abord (la file, en petits lots), puis les TÉLÉCHARGEMENTS (les tâches enregistrées par
 * les modules, dans leur ordre d'enregistrement), chacune au plus une fois par son intervalle (RG-HL-34 : le contenu
 * de l'étude au plus une fois par 24 h, l'état au plus une fois par 10 min), sauf à la connexion ou sur « Mettre à
 * jour maintenant ». Un envoi qui s'arrête sur un échec global empêche les téléchargements : à Koumé, le peu de réseau
 * sert d'abord à ne rien perdre.
 *
 * <p>POINT D'ENREGISTREMENT des modules : {@link registerDownloadTask} (le « fournisseur de paquet » de chaque module,
 * ex. `study.state` et `study.content` en OFF-1), à côté de `registerOutboxHandler` (son « gestionnaire
 * d'écriture »).
 */

export type SyncReason = 'login' | 'start' | 'foreground' | 'network' | 'retry' | 'manual' | 'write';

export interface DownloadTask {
  /** Ex. 'study.state', 'study.content'. */
  id: string;
  /** 10 min (état), 24 h (contenu). */
  minIntervalMs: number;
  /** Compte pour « dernière mise à jour complète ». */
  full: boolean;
  /**
   * Lève en cas d'échec (l'erreur axios : un échec de transport arrête les tâches suivantes). Épingle `ctx.token`
   * (en-tête `Authorization` explicite) et n'écrit que sous `ctx.ownerId` : jamais sous l'identité d'un autre compte.
   */
  run(ctx: { ownerId: string; token: string; force: boolean }): Promise<void>;
}

export interface SyncRunState {
  running: boolean;
  phase: 'idle' | 'sending' | 'downloading';
  /** Ressource `meta`. */
  lastFullSyncAt: string | null;
  lastRunAt: string | null;
  /** Raison du passage en cours (null au repos) — revue OFF-1 : le bandeau tait un passage `write` en ligne. */
  reason: SyncReason | null;
}

interface SyncMeta {
  lastFullSyncAt: string | null;
  lastTaskRunAt: Record<string, string>;
}

const WRITE_DEBOUNCE_MS = 1_500;
/** Nouveaux essais après un passage qui laisse des envois en attente ou qui échoue (§3.6, point 6). */
const RETRY_DELAYS_MS = [15_000, 30_000, 60_000, 120_000, 300_000];

const tasks: DownloadTask[] = [];

// ─── Session liée ─────────────────────────────────────────────────────────────────────────────

let boundOwner: string | null = null;
let boundToken: string | null = null;
let generation = 0;
let meta: SyncMeta = { lastFullSyncAt: null, lastTaskRunAt: {} };
/** Raison la plus forte demandée avant que la session soit liée (ex. `login` avant la fin du claim). */
let deferredReason: SyncReason | null = null;

let state: SyncRunState = { running: false, phase: 'idle', lastFullSyncAt: null, lastRunAt: null, reason: null };
const listeners = new Set<() => void>();
function publish(patch: Partial<SyncRunState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryIndex = 0;
let writeTimer: ReturnType<typeof setTimeout> | null = null;

function clearRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

// `touchOutbox` → `runSync('write')`, anti-rebond de 1,5 s : une saisie au clavier ne lance pas un envoi par lettre.
onOutboxTouched(() => {
  if (writeTimer) clearTimeout(writeTimer);
  writeTimer = setTimeout(() => {
    writeTimer = null;
    void runSync('write');
  }, WRITE_DEBOUNCE_MS);
});

const forced = (r: SyncReason) => r === 'login' || r === 'manual';
const rank = (r: SyncReason) => (r === 'login' ? 3 : r === 'manual' ? 2 : r === 'write' ? 0 : 1);

/** Enregistre la tâche de téléchargement d'un module (« fournisseur de paquet »). Une même id n'est gardée qu'une fois. */
export function registerDownloadTask(task: DownloadTask): void {
  const i = tasks.findIndex((t) => t.id === task.id);
  if (i >= 0) tasks[i] = task;
  else tasks.push(task);
}

/**
 * Lie l'orchestrateur à la session (appelé par `claimOffline` une fois la file réclamée). Relit `meta` du compte,
 * puis lance la synchronisation demandée entre-temps, s'il y en a une.
 */
export async function bindSyncSession(ownerId: string, token: string): Promise<void> {
  const myGen = generation;
  const env = await readOwned<SyncMeta>(ownerId, META_RESOURCE);
  if (generation !== myGen) return;
  const value = env?.value;
  meta = {
    lastFullSyncAt: typeof value?.lastFullSyncAt === 'string' ? value.lastFullSyncAt : null,
    lastTaskRunAt: value?.lastTaskRunAt && typeof value.lastTaskRunAt === 'object' ? { ...value.lastTaskRunAt } : {},
  };
  boundOwner = ownerId;
  boundToken = token;
  publish({ lastFullSyncAt: meta.lastFullSyncAt });
  const reason = deferredReason;
  deferredReason = null;
  if (reason) void runSync(reason);
}

/** Détache l'orchestrateur (synchrone, appelé par `releaseOffline`) : un passage en cours s'arrête à l'étape suivante. */
export function unbindSyncSession(): void {
  generation += 1;
  boundOwner = null;
  boundToken = null;
  deferredReason = null;
  meta = { lastFullSyncAt: null, lastTaskRunAt: {} };
  clearRetry();
  retryIndex = 0;
  if (writeTimer) clearTimeout(writeTimer);
  writeTimer = null;
  publish({ running: false, phase: 'idle', lastFullSyncAt: null, lastRunAt: null, reason: null });
}

// ─── runSync ──────────────────────────────────────────────────────────────────────────────────

let current: Promise<void> | null = null;
let currentForced = false;
let again: SyncReason | null = null;

/**
 * Lance un passage de synchronisation (§3.6, déroulé). Sans session liée : mémorisé et lancé à la liaison. NetInfo
 * hors ligne : rien, sauf `manual`. Un seul passage à la fois ; un `manual` / `login` pendant un passage non forcé en
 * programme un second, juste après.
 */
export function runSync(reason: SyncReason): Promise<void> {
  if (!boundOwner || !boundToken) {
    if (!deferredReason || rank(reason) > rank(deferredReason)) deferredReason = reason;
    return Promise.resolve();
  }
  if (current) {
    if (forced(reason) && !currentForced) {
      if (!again || rank(reason) > rank(again)) again = reason;
    }
    return current;
  }
  if (reason !== 'manual' && !getNetworkSnapshot().netOnline) return Promise.resolve();
  currentForced = forced(reason);
  current = pass(reason).finally(() => {
    current = null;
    currentForced = false;
    const next = again;
    again = null;
    if (next) void runSync(next);
  });
  return current;
}

async function pass(reason: SyncReason): Promise<void> {
  const myGen = generation;
  const ownerId = boundOwner!;
  const token = boundToken!;
  const live = () => generation === myGen;
  const force = forced(reason);
  let failed = false;
  clearRetry();
  const isDue = (task: DownloadTask) => {
    const last = meta.lastTaskRunAt[task.id] ? Date.parse(meta.lastTaskRunAt[task.id]) : NaN;
    return force || Number.isNaN(last) || Date.now() - last >= task.minIntervalMs;
  };
  // Rien à envoyer ni à télécharger (cas courant d'un retour au premier plan) : pas de passage, donc pas de
  // « Synchronisation… » qui clignote dans le bandeau.
  const now = Date.now();
  const sendable = getOutboxSnapshot().pending.some((p) => !p.nextAttemptAt || Date.parse(p.nextAttemptAt) <= now);
  const hasWork = sendable || (reason !== 'write' && tasks.some(isDue));
  if (!hasWork) {
    scheduleRetry(false);
    return;
  }
  publish({ running: true, phase: 'sending', reason });
  try {
    // 1. Envois d'abord.
    const sent = await flushOutbox();
    if (!live()) return;
    if (sent === 'stopped') failed = true;

    // 2. Téléchargements (sauf après une simple écriture, et jamais après un envoi arrêté).
    if (!failed && reason !== 'write') {
      publish({ phase: 'downloading' });
      // Sans tâche `full` enregistrée (aucun module), il n'y a pas de « mise à jour complète » à dater.
      let allFullOk = tasks.some((t) => t.full);
      /** Au moins une tâche `full` a réellement tourné : sinon la date de la dernière mise à jour ne bouge pas. */
      let ranFull = false;
      for (const task of tasks) {
        if (!live()) return;
        if (!isDue(task)) continue; // à jour : compte comme réussie pour la mise à jour complète
        try {
          await task.run({ ownerId, token, force });
          if (!live()) return;
          reportTransport(true);
          reportSession(false);
          if (task.full) ranFull = true;
          meta = { ...meta, lastTaskRunAt: { ...meta.lastTaskRunAt, [task.id]: new Date().toISOString() } };
          await writeOwned<SyncMeta>(ownerId, META_RESOURCE, meta);
        } catch (e) {
          if (!live()) return;
          failed = true;
          if (task.full) allFullOk = false;
          if (isTransportFailure(e)) {
            reportTransport(false);
            allFullOk = false; // les tâches suivantes ne seront pas tentées
            break; // le transport ne passe pas : inutile d'essayer les suivantes
          }
          // Avenant A2 (D-HL-29, JP 07/12, contrat 04 §14.F) : seule une RÉPONSE HTTP dit quelque chose du réseau. Une
          // erreur sans réponse qui n'est pas un échec de transport (ex. « compte pas encore connu » juste après la
          // connexion, tâche retentée) ne doit pas faire passer l'application « hors ligne » 60 s (RG-HL-35 / 46).
          if ((e as { response?: unknown } | null)?.response) {
            reportTransport(true);
            // JP 29/12 (§10.2) : jeton refusé (mot de passe réinitialisé…) → « Se reconnecter », rien n'est effacé.
            if (isSessionRefusal(toSendFailure(e))) reportSession(true);
          }
        }
      }
      // 3. « Dernière mise à jour complète » : toutes les tâches `full` réussies dans ce passage ou encore à jour (dans
      //    leur intervalle), dont au moins une a tourné.
      if (allFullOk && ranFull && live()) {
        meta = { ...meta, lastFullSyncAt: new Date().toISOString() };
        await writeOwned<SyncMeta>(ownerId, META_RESOURCE, meta);
        publish({ lastFullSyncAt: meta.lastFullSyncAt });
      }
    }
  } catch {
    failed = true;
  } finally {
    if (live()) {
      publish({ running: false, phase: 'idle', lastRunAt: new Date().toISOString(), reason: null });
      scheduleRetry(failed);
    }
  }
}

/**
 * Nouvel essai `runSync('retry')` : 15 s, 30 s, 1 min, 2 min, puis 5 min au plus, tant que l'application est au premier
 * plan, après un passage qui échoue ou qui laisse des envois en attente. Le compteur repart à zéro après un passage
 * sans échec.
 */
function scheduleRetry(failed: boolean) {
  clearRetry();
  const pending = getOutboxSnapshot().pending.length > 0;
  if (!failed) retryIndex = 0;
  if (!failed && !pending) return;
  let delay = RETRY_DELAYS_MS[Math.min(retryIndex, RETRY_DELAYS_MS.length - 1)];
  if (failed) {
    retryIndex += 1;
  } else {
    // Rien d'échoué, mais des éléments espacés (RETRY du serveur) : attendre le premier qui redevient éligible. Sans
    // élément espacé, ce qui reste n'a pas (encore) de gestionnaire enregistré : inutile de boucler, la prochaine
    // écriture ou le prochain déclencheur le reprendra.
    const next = nextOutboxAttemptAt();
    if (next === null) return;
    delay = Math.min(Math.max(delay, next - Date.now()), RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1]);
  }
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (AppState.currentState !== 'active') return; // le retour au premier plan relancera
    void runSync('retry');
  }, delay);
}

// ─── Lecture de l'état ────────────────────────────────────────────────────────────────────────

export function getSyncRunState(): SyncRunState {
  return state;
}

export function subscribeSyncRun(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSyncRunState(): SyncRunState {
  return useSyncExternalStore(subscribeSyncRun, getSyncRunState, getSyncRunState);
}
