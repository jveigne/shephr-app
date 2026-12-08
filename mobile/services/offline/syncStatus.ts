import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { useAuth } from '@/contexts/AuthContext';
import { isCacheResource, listOwnedResources, subscribeOwned } from '@/services/offline/ownedStore';
import { useNetworkStatus } from '@/services/offline/network';
import { useOutbox } from '@/services/offline/outbox';
import { subscribeSyncRun, getSyncRunState, useSyncRunState } from '@/services/offline/orchestrator';
import { fmtDate } from '@/utils/format';

/**
 * D-HL-11 (JP 07/12, lot OFF-0) — ÉTAT AGRÉGÉ du hors ligne pour le bandeau global et l'écran « Synchronisation »
 * (contrat 07_12_2026/02 §3.7).
 *
 * <p>D-HL-15 (JP 07/12, avenant A1, contrat 07_12_2026/04 §2.5) : les anciennes files (`eventQueue`, avancement de
 * l'enseignement) migrent dans la file générique (OFF-2 / OFF-5) ; leurs compteurs ne sont plus lus ici.
 */

export interface SyncStatus {
  /** `network.online` (RG-HL-35). */
  online: boolean;
  /** runSync en cours. */
  syncing: boolean;
  /**
   * Revue OFF-1 (JP 07/12) : le passage en cours n'est qu'un envoi d'écriture (`write`, anti-rebond après une saisie)
   * — en ligne, le bandeau ne l'annonce pas (sinon l'écran sauterait de 28 pt à chaque réponse).
   */
  quietSync: boolean;
  /**
   * Revue OFF-1 (JP 07/12) : écritures en attente QUI ONT DÉJÀ ÉCHOUÉ au moins une fois (file : essai ou échec noté)
   * (A1 : la file seule). En ligne, c'est ce compte que montre le bandeau : un envoi qui part normalement dans la
   * seconde ne l'affiche pas.
   */
  stuckCount: number;
  /** outbox.pending (A1 : la file seule). */
  pendingCount: number;
  /** outbox.rejected. */
  rejectedCount: number;
  /** outbox.sessionExpired. */
  sessionExpired: boolean;
  lastFullSyncAt: string | null;
  /** Au moins une ressource de cache présente pour ce compte. */
  hasData: boolean;
}

// ─── Compteurs relus (présence de données) ──────────────────────────────────────

interface Aux {
  ownerId: string | null;
  hasData: boolean;
}

let aux: Aux = { ownerId: null, hasData: false };
const auxListeners = new Set<() => void>();
let auxOwner: string | null = null;
let auxRefreshing: Promise<void> | null = null;
let auxAgain = false;

async function refreshAux(): Promise<void> {
  const ownerId = auxOwner;
  if (!ownerId) {
    if (aux.ownerId !== null) {
      aux = { ownerId: null, hasData: false };
      auxListeners.forEach((l) => l());
    }
    return;
  }
  const names = await listOwnedResources(ownerId);
  if (auxOwner !== ownerId) return;
  const hasData = names.some(isCacheResource);
  if (aux.ownerId === ownerId && aux.hasData === hasData) return;
  aux = { ownerId, hasData };
  auxListeners.forEach((l) => l());
}

/** Relit les compteurs (un seul calcul à la fois, un second programmé si demandé entre-temps). */
function requestAux(): void {
  if (auxRefreshing) {
    auxAgain = true;
    return;
  }
  auxRefreshing = refreshAux()
    .catch(() => undefined)
    .finally(() => {
      auxRefreshing = null;
      if (auxAgain) {
        auxAgain = false;
        requestAux();
      }
    });
}

let auxInstalled = false;
function installAux() {
  if (auxInstalled) return;
  auxInstalled = true;
  // Fin d'un passage de synchronisation.
  let wasRunning = getSyncRunState().running;
  subscribeSyncRun(() => {
    const running = getSyncRunState().running;
    if (wasRunning && !running) requestAux();
    wasRunning = running;
  });
  // Retour au premier plan.
  AppState.addEventListener('change', (next) => {
    if (next === 'active') requestAux();
  });
  // Une ressource de cache écrite ou retirée : `hasData` peut changer.
  subscribeOwned((ownerId, resource) => {
    if (ownerId === auxOwner && isCacheResource(resource)) requestAux();
  });
}

function setAuxOwner(ownerId: string | null) {
  installAux();
  if (auxOwner === ownerId) return;
  auxOwner = ownerId;
  requestAux();
}

function subscribeAux(listener: () => void) {
  auxListeners.add(listener);
  return () => {
    auxListeners.delete(listener);
  };
}

const getAux = () => aux;

/** Demande une relecture des compteurs. */
export function refreshSyncStatusCounters(): void {
  requestAux();
}

// ─── Hook ─────────────────────────────────────────────────────────────────────────────────────

export function useSyncStatus(): SyncStatus {
  const { me, token } = useAuth();
  const ownerId = token && me?.id ? me.id : null;
  const network = useNetworkStatus();
  const outbox = useOutbox();
  const run = useSyncRunState();
  const counters = useSyncExternalStore(subscribeAux, getAux, getAux);

  useEffect(() => {
    setAuxOwner(ownerId);
  }, [ownerId]);

  const mineOutbox = ownerId !== null && outbox.ownerId === ownerId;
  const mineAux = ownerId !== null && counters.ownerId === ownerId;
  const mineStuck = mineOutbox ? outbox.pending.filter((p) => p.attempts > 0 || p.lastFailure != null).length : 0;
  return {
    online: network.online,
    syncing: run.running,
    quietSync: run.running && run.reason === 'write',
    stuckCount: mineStuck,
    pendingCount: mineOutbox ? outbox.pending.length : 0,
    rejectedCount: mineOutbox ? outbox.rejected.length : 0,
    sessionExpired: mineOutbox && outbox.sessionExpired,
    lastFullSyncAt: run.lastFullSyncAt,
    hasData: mineAux && counters.hasData,
  };
}

/**
 * Paramètres de `offline.dateAt` (« {{date}} à {{time}} ») : `fmtDate` et `HH:mm` locaux (§3.7). `null` pour une date
 * illisible.
 */
export function offlineDateParams(iso: string | null): { date: string; time: string } | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return { date: fmtDate(d), time };
}
