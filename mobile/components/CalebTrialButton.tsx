import React from 'react';
import PlanTrialButton from '@/components/PlanTrialButton';

/**
 * Bouton « Activer l'offre Caleb pour 1 an » — lot « ESS » (JP 30/11, contrat
 * `cmfipraise-backend/docs/shephr/30_11_2026/01_Contrat_Essai_Caleb.md` §9.1).
 *
 * <p>D-ESS-01 (JP 30/11) : année offerte du plan personnel `DIRIGEANT_HIERARCHIE` (axe CHAÎNE), en UN
 * appui, sans paiement, sans carte, sans code. D-ESS-04 (JP 30/11) : AUCUN prix, montant, période,
 * mention de paiement, carte ni code.
 *
 * <p>D-ESS-16 (JP 30/11, avenant `02_Avenant_Essai_Nehemie_Josue.md` §7) : simple enveloppe de
 * `PlanTrialButton kind="caleb"` (logique commune avec l'essai Néhémie) — comportement inchangé.
 */
export default function CalebTrialButton() {
  return <PlanTrialButton kind="caleb" />;
}
