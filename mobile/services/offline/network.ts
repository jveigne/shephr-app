import { useSyncExternalStore } from 'react';
import axios from 'axios';
import NetInfo from '@react-native-community/netinfo';
import { isOnline } from '@/services/eventQueue';

/**
 * D-HL-11 (JP 07/12, lot OFF-0) — ÉTAT DU RÉSEAU du socle hors ligne (contrat 07_12_2026/02 §3.3).
 *
 * <p>À Koumé (Bertoua) NetInfo dit « en ligne » alors que rien ne passe : seuls les délais protègent. D'où le
 * « réseau dégradé » (RG-HL-35) : un échec de TRANSPORT (pas de réponse, délai dépassé) fait considérer l'application
 * hors ligne pendant 60 s, ou jusqu'au prochain succès, même si NetInfo dit le contraire. Toute requête du socle
 * rapporte son issue par {@link reportTransport}.
 *
 * <p>`isOnline` reste celui d'`eventQueue.ts` (null = en ligne) : il n'est pas dupliqué. Un seul écouteur NetInfo,
 * installé au premier abonnement (module singleton).
 */

export const READ_TIMEOUT_MS = 8_000; // revalidation d'une lecture en arrière-plan
export const STATE_TIMEOUT_MS = 15_000; // GET /study/offline/state
export const CONTENT_TIMEOUT_MS = 120_000; // GET /study/offline/content (gros, une fois par jour)
export const SYNC_TIMEOUT_MS = 20_000; // POST /study/offline/sync (un lot)
export const DIRECT_WRITE_TIMEOUT_MS = 8_000; // pilotage en ligne avant repli sur la file
export const DEGRADED_WINDOW_MS = 60_000; // RG-HL-35

export interface NetworkSnapshot {
  /** NetInfo, via `isOnline()` d'eventQueue (null = en ligne). */
  netOnline: boolean;
  /** Échec de transport depuis moins de 60 s, sans succès depuis. */
  degraded: boolean;
  /** `netOnline && !degraded`. */
  online: boolean;
}

let netOnline = true;
/** Instant (ms) du dernier échec de transport non suivi d'un succès ; null sinon. */
let failedAt: number | null = null;
let degradedTimer: ReturnType<typeof setTimeout> | null = null;

let snapshot: NetworkSnapshot = { netOnline: true, degraded: false, online: true };
const listeners = new Set<() => void>();
let netInfoInstalled = false;

function recompute() {
  const degraded = failedAt !== null && Date.now() - failedAt < DEGRADED_WINDOW_MS;
  const next: NetworkSnapshot = { netOnline, degraded, online: netOnline && !degraded };
  if (
    next.netOnline === snapshot.netOnline &&
    next.degraded === snapshot.degraded &&
    next.online === snapshot.online
  ) {
    return;
  }
  snapshot = next;
  listeners.forEach((l) => l());
}

function installNetInfo() {
  if (netInfoInstalled) return;
  netInfoInstalled = true;
  // Appelé tout de suite avec l'état courant, puis à chaque changement.
  NetInfo.addEventListener((state) => {
    netOnline = isOnline(state);
    recompute();
  });
}

export function getNetworkSnapshot(): NetworkSnapshot {
  return snapshot;
}

export function subscribeNetwork(listener: () => void): () => void {
  installNetInfo();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** État du réseau, à jour en direct (useSyncExternalStore). */
export function useNetworkStatus(): NetworkSnapshot {
  return useSyncExternalStore(subscribeNetwork, getNetworkSnapshot, getNetworkSnapshot);
}

/**
 * À appeler après CHAQUE requête du socle : `true` = une réponse HTTP est arrivée (même 4xx / 5xx), `false` = échec
 * de transport (RG-HL-35).
 */
export function reportTransport(responded: boolean): void {
  installNetInfo();
  if (degradedTimer) {
    clearTimeout(degradedTimer);
    degradedTimer = null;
  }
  if (responded) {
    failedAt = null;
  } else {
    failedAt = Date.now();
    // La fenêtre se referme d'elle-même : sans ce minuteur, le bandeau resterait « hors ligne » jusqu'au prochain
    // évènement.
    degradedTimer = setTimeout(() => {
      degradedTimer = null;
      recompute();
    }, DEGRADED_WINDOW_MS + 50);
  }
  recompute();
}

/** Échec de transport : erreur axios sans `response` (réseau, délai `ECONNABORTED`), annulation exclue. */
export function isTransportFailure(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  if (axios.isCancel(e)) return false;
  const err = e as { isAxiosError?: boolean; response?: unknown; code?: string };
  if (err.code === 'ERR_CANCELED') return false;
  return err.isAxiosError === true && !err.response;
}
