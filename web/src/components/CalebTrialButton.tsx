import type { PersonalPlan } from '../services/entitlementsApi';
import { PlanTrialButton } from './PlanTrialButton';

// ---------------------------------------------------------------------------------------------
//  Essai Caleb d'un an — lot « ESS » (contrat 30_11_2026/01_Contrat_Essai_Caleb.md §9.2, JP 30/11).
//  D-ESS-01 : « Activer l'offre Caleb pour 1 an », un clic, sans paiement, sans carte, sans code.
//  D-ESS-02 / 03 : éligibilité décidée par le SERVEUR seul (`PersonalPlan.trialAvailable`, RG-ESS-06).
//  Avenant 02 §7 (D-ESS-10..17, JP 30/11) : simple enveloppe de `PlanTrialButton` (logique commune aux
//  offres Caleb et Néhémie) — appels du lot ESS inchangés.
// ---------------------------------------------------------------------------------------------

export function CalebTrialButton({ plan, size = 'md' }: { plan: PersonalPlan | null; size?: 'md' | 'sm' }) {
  return <PlanTrialButton kind="caleb" available={!!plan?.trialAvailable} size={size} />;
}
