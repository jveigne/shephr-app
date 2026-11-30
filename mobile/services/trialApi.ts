import { apiClient } from '@/services/apiClient';

/**
 * Année offerte de l'offre Caleb — lot « ESS » (JP 30/11, contrat
 * `cmfipraise-backend/docs/shephr/30_11_2026/01_Contrat_Essai_Caleb.md` §3 / §8.2).
 *
 * D-ESS-01 (JP 30/11) : essai gratuit d'un an du plan personnel `DIRIGEANT_HIERARCHIE` (code de droit
 * `HIERARCHIE_SUIVI`, axe CHAÎNE), activé en UN appui, sans paiement, sans carte, sans code.
 * D-ESS-10 (JP 30/11, avenant `02_Avenant_Essai_Nehemie_Josue.md`) : même chose pour l'offre Néhémie,
 * une fois par ville.
 * D-ESS-04 (JP 30/11) : seule exception mobile à « aucun bouton d'offre » (D-ABO-13 / D-OFF-09) — la
 * route ne porte AUCUN montant. Pas de `billingApi.ts` recréé (D-OFF-10).
 */

/**
 * Mirrors com.excellence.back.billing.BillingDtos.TrialActivation — D-ESS-01 (JP 30/11) ; `localityId` /
 * `localityName` ajoutés par D-ESS-10 (JP 30/11, avenant `02_Avenant_Essai_Nehemie_Josue.md` §3.1).
 */
export interface TrialActivation {
  /** Référence de l'abonnement ESSAI créé (`ABO-000123`). */
  reference: string;
  /** `DIRIGEANT_HIERARCHIE` (Caleb) ou `EGLISE_VILLE` (Néhémie, D-ESS-10). */
  planCode: string;
  /** Nom de l'offre dans la langue du compte. */
  offerName: string;
  /** RG-ESS-03 — fin INCLUSE (`YYYY-MM-DD`, Europe/Paris). */
  endDate: string;
  /** D-ESS-10 (JP 30/11) — Néhémie : la ville ; null sinon. */
  localityId: string | null;
  /** D-ESS-10 (JP 30/11) — Néhémie : nom de la ville ; null sinon. */
  localityName: string | null;
}

/** Lecture tolérante (serveur antérieur à l'avenant 02 : pas de ville). */
function toActivation(data: any): TrialActivation {
  return {
    reference: data?.reference,
    planCode: data?.planCode,
    offerName: data?.offerName,
    endDate: data?.endDate,
    localityId: data?.localityId ?? null,
    localityName: data?.localityName ?? null,
  };
}

/**
 * `POST /api/church/billing/trials/caleb` (authentifié, sans corps) → `201 TrialActivation`.
 * Erreurs (code dans `error`) : 403 `NOT_LEADER`, 404 `BILLING_OFFER_NOT_FOUND`, 422
 * `SUBSCRIPTION_CHECKOUT_PENDING` / `SUBSCRIPTION_ALREADY_ACTIVE` / `TRIAL_ALREADY_USED`, 429.
 */
export async function activateCalebTrial(): Promise<TrialActivation> {
  const { data } = await apiClient.post<TrialActivation>('/api/church/billing/trials/caleb');
  return toActivation(data);
}

/**
 * D-ESS-10 / 11 / 12 (JP 30/11, avenant 02 §3) — année offerte de l'offre Néhémie (plan de VILLE
 * `EGLISE_VILLE`, axe GÉOGRAPHIQUE), une fois par ville.
 * `POST /api/church/billing/trials/nehemie { localityId }` → `201 TrialActivation`.
 * Erreurs (code dans `error`) : 400 `BILLING_LOCALITY_REQUIRED`, 403 `NOT_LOCALITY_LEADER`, 404
 * `BILLING_OFFER_NOT_FOUND` / `RESOURCE_NOT_FOUND`, 422 `SUBSCRIPTION_CHECKOUT_PENDING` /
 * `SUBSCRIPTION_ALREADY_ACTIVE` / `TRIAL_ALREADY_USED`, 429 (limiteur partagé avec Caleb).
 * Aucun montant en entrée ni en sortie (D-ESS-16). Josué (`/trials/josue`, [J]) : après la fusion
 * de `feat/conf-pays` (avenant 02 §0).
 */
export async function activateNehemieTrial(localityId: string): Promise<TrialActivation> {
  const { data } = await apiClient.post<TrialActivation>('/api/church/billing/trials/nehemie', { localityId });
  return toActivation(data);
}

/**
 * Codes d'erreur traduits sous `offers.trial.errors.*` (contrat §3.2 / §10.2) ou
 * `offers.trial.nehemie.errors.*` (avenant 02 §10.2, D-ESS-12 — `PlanTrialButton` choisit la clé).
 */
const KNOWN_ERRORS = new Set([
  'TRIAL_ALREADY_USED',
  'SUBSCRIPTION_ALREADY_ACTIVE',
  'SUBSCRIPTION_CHECKOUT_PENDING',
  'NOT_LEADER',
  'BILLING_OFFER_NOT_FOUND',
  'TOO_MANY_REQUESTS',
  // D-ESS-12 (JP 30/11) — essai Néhémie.
  'NOT_LOCALITY_LEADER',
  'BILLING_LOCALITY_REQUIRED',
  'RESOURCE_NOT_FOUND',
]);

/** Code connu d'un refus de l'activation (429 sans `error` → `TOO_MANY_REQUESTS`), sinon null. */
export function trialErrorCode(err: unknown): string | null {
  const response = (err as any)?.response;
  if (!response) return null;
  const code = response.data?.error;
  if (typeof code === 'string' && KNOWN_ERRORS.has(code)) return code;
  if (response.status === 429) return 'TOO_MANY_REQUESTS';
  return null;
}
