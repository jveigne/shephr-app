import { currentOfflineOwner, isOfflineOwnerActive, subscribeOwned } from '@/services/offline/ownedStore';
import { getOutboxSnapshot } from '@/services/offline/outbox';
import { getSyncRunState, subscribeSyncRun } from '@/services/offline/orchestrator';
import { registerOfflineAccountHooks } from '@/services/offline/session';
import { registerFailureNamespace } from '@/services/offline/lotKit';
import { DOCUMENTS_READ } from '@/services/documentReadCache';
import { TEACHING_CHAPTERS_INDEX } from '@/services/offline/teachingLocal';
import { enforceStorageBudget, forgetStorageUsage } from '@/services/offline/storageBudget';

/**
 * D-HL-34 (JP 08/12, chantier « hors-ligne total », lot OFF-6, contrat 07_12_2026/06 §4.8) — ENREGISTREMENTS du budget
 * de stockage adaptatif, chargés par effet de bord depuis `components/OfflineSync`. AUCUNE tâche de téléchargement :
 * seulement des moments de calcul.
 * <ul>
 *   <li>prise de possession d'un compte → calcul forcé, différé de 5 s (ne retarde jamais la prise de possession) ;</li>
 *   <li>fin d'un passage de synchronisation → calcul (au plus un par minute) ;</li>
 *   <li>écriture de `documents.read` (PDF gardé) ou de `teaching.chapters-idx` (chapitre gardé) → calcul après 3 s
 *       d'accalmie (au plus un par minute).</li>
 * </ul>
 * Plus le code de file `OFFLINE_DISK_READ` (D-HL-40 a), traduit dans `offline.storage.errors`.
 */

const CLAIM_DELAY_MS = 5_000;
const WRITE_DEBOUNCE_MS = 3_000;

registerFailureNamespace('offline.storage.errors', ['OFFLINE_DISK_READ']);

let claimTimer: ReturnType<typeof setTimeout> | null = null;
let writeTimer: ReturnType<typeof setTimeout> | null = null;

function clearTimers() {
  if (claimTimer) clearTimeout(claimTimer);
  if (writeTimer) clearTimeout(writeTimer);
  claimTimer = null;
  writeTimer = null;
}

registerOfflineAccountHooks({
  async claim(ownerId) {
    if (claimTimer) clearTimeout(claimTimer);
    claimTimer = setTimeout(() => {
      claimTimer = null;
      if (currentOfflineOwner() === ownerId) void enforceStorageBudget(ownerId, { force: true });
    }, CLAIM_DELAY_MS);
  },
  release() {
    clearTimers();
    forgetStorageUsage();
  },
});

let wasRunning = getSyncRunState().running;
subscribeSyncRun(() => {
  const running = getSyncRunState().running;
  if (wasRunning && !running) {
    // D-HL-34 (JP 08/12, étape G) : la fin d'un passage publiée par `unbindSyncSession` (déconnexion, reconnexion) n'est
    // pas un moment de calcul — seulement une session liée (file au compte, propriétaire actif).
    const owner = currentOfflineOwner();
    if (owner && isOfflineOwnerActive(owner) && getOutboxSnapshot().ownerId === owner) void enforceStorageBudget(owner);
  }
  wasRunning = running;
});

subscribeOwned((ownerId, resource) => {
  if (resource !== DOCUMENTS_READ && resource !== TEACHING_CHAPTERS_INDEX) return;
  if (writeTimer) clearTimeout(writeTimer);
  writeTimer = setTimeout(() => {
    writeTimer = null;
    if (currentOfflineOwner() === ownerId) void enforceStorageBudget(ownerId);
  }, WRITE_DEBOUNCE_MS);
});
