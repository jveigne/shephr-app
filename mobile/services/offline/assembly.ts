// D-HL-15 (JP 07/12, avenant A1, contrat 07_12_2026/04 §2.6) — fichier d'enregistrement du lot OFF-3 (gestionnaire de
// file, tâches de téléchargement, crochets de compte). Propriété du lot OFF-3 ; importé une fois par
// `components/OfflineSync`.
import { ASSEMBLY_ERROR_CODES, ASSEMBLY_OFFLINE_ERROR_CODES } from '@/services/assemblyApi';
import { registerOutboxHandler } from '@/services/offline/outbox';
import { registerOfflineAccountHooks } from '@/services/offline/session';
import { registerFailureNamespace } from '@/services/offline/lotKit';
import { assemblyOutboxHandler } from '@/services/offline/assemblySync';
import { claimAssemblyLocal, releaseAssemblyLocal } from '@/services/offline/assemblyLocal';
// Effet de bord : enregistre la tâche `assembly.pack` (contrat §6.3).
import '@/services/offline/assemblyPack';

/**
 * Lot OFF-3 — Vie d'assemblée hors ligne (JP 07/12, contrat 07_12_2026/04 §6) : D-HL-21 (idempotence serveur, conflit
 * `MEETING_CHANGED_SINCE`), D-HL-22 (personnes sans l'application créées hors ligne, identifiants `l-{clientId}`).
 */

// D-HL-21 (JP 07/12, §6.6) : rangs 200 (personnes) puis 210 (CR), un élément par envoi.
registerOutboxHandler(assemblyOutboxHandler);

// Refus traduits : codes métier existants (`assemblyLife.errors.*`), puis codes hors ligne (`offline.assembly.errors.*`).
registerFailureNamespace('assemblyLife.errors', ASSEMBLY_ERROR_CODES);
registerFailureNamespace('offline.assembly.errors', ASSEMBLY_OFFLINE_ERROR_CODES);

// RG-HL-42 / RG-HL-48 : magasin du compte chargé (purge, remise en file) à la prise de possession ; mémoire oubliée au
// changement de session.
registerOfflineAccountHooks({
  async claim(ownerId) {
    await claimAssemblyLocal(ownerId);
  },
  release() {
    releaseAssemblyLocal();
  },
});
