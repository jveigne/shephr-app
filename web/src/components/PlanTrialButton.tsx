import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from './ui';
import { Icon } from './Icon';
import { useToast } from './Toast';
import { activateCalebTrial, activateNehemieTrial, type TrialActivation } from '../services/billingApi';
import { useOffersEnabled } from '../utils/offers';
import { billingErrMsg, fmtLocalDay } from '../pages/Billing';

// ---------------------------------------------------------------------------------------------
//  Bouton d'année offerte, commun aux offres — lot « ESS » (contrat 30_11_2026/01 §9.2) étendu par
//  l'avenant 02 (30_11_2026/02_Avenant_Essai_Nehemie_Josue.md §7, D-ESS-10..17, JP 30/11).
//  - `caleb` : D-ESS-01, `POST /billing/trials/caleb` (plan personnel, axe CHAÎNE).
//  - `nehemie` : D-ESS-10 / 11 / 12, `POST /billing/trials/nehemie { localityId }` — UNE ville (axe
//    GÉOGRAPHIQUE), une seule fois par ville, aucune limite par compte.
//  - `national` (Josué, D-ESS-13) : [J] reporté jusqu'à la fusion de `feat/conf-pays` (avenant §0, §15).
//  Éligibilité décidée par le SERVEUR seul (`available` = `trialAvailable` reçu) — rien n'est recalculé ici.
//  Succès : toast puis `invalidateQueries()` SANS filtre (le droit change listes de villes, Sidebar,
//  Étude, Journal, Évènements, Hiérarchie… : tout relire ; même compte, aucune fuite).
//  Erreur : message sous le bouton ; sur les trois 422 (droit déjà ouvert, caisse en cours, essai déjà
//  utilisé), toast `error` aussi (le bouton disparaît à la relecture) et relecture des clés de l'offre.
//  Aucun prix ni montant (la réponse `TrialActivation` n'en porte pas).
// ---------------------------------------------------------------------------------------------

export type PlanTrialKind = 'caleb' | 'nehemie';

const REFRESH_ON = new Set(['TRIAL_ALREADY_USED', 'SUBSCRIPTION_ALREADY_ACTIVE', 'SUBSCRIPTION_CHECKOUT_PENDING']);

function errorCode(err: unknown): string | null {
  return (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? null;
}

export function PlanTrialButton({
  kind,
  available,
  localityId,
  cityName,
  size = 'md',
}: {
  kind: PlanTrialKind;
  /** `trialAvailable` du serveur (Caleb : `PersonalPlan` ; Néhémie : la ville, RG-ESS-19). */
  available: boolean;
  /** Néhémie : la ville (obligatoire — sans elle, rien n'est rendu). */
  localityId?: string;
  /** Néhémie : nom de la ville affiché dans le sous-texte. */
  cityName?: string | null;
  size?: 'md' | 'sm';
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { push } = useToast();
  const offers = useOffersEnabled();
  const nehemie = kind === 'nehemie';

  const trialM = useMutation<TrialActivation, unknown, void>({
    mutationFn: () => (nehemie ? activateNehemieTrial(localityId as string) : activateCalebTrial()),
    onSuccess: (res) => {
      const date = fmtLocalDay(res.endDate, i18n.language);
      push({
        kind: 'ok',
        title: nehemie
          ? t('offers.trial.nehemie.activated', { city: res.localityName ?? cityName ?? '', date })
          : t('offers.trial.activated', { date }),
      });
      void qc.invalidateQueries();
    },
    onError: (err) => {
      const code = errorCode(err);
      if (code && REFRESH_ON.has(code)) {
        // Revue ESS (30/11) : la relecture passe `trialAvailable` à faux et le bouton (donc son message) disparaît —
        // l'explication part aussi en toast pour rester lisible.
        push({ kind: 'error', title: errMsg(err) });
        if (nehemie) {
          void qc.invalidateQueries({ queryKey: ['entitlements', localityId] });
          void qc.invalidateQueries({ queryKey: ['assembly', 'study', 'localities'] });
          void qc.invalidateQueries({ queryKey: ['assembly', 'localities'] });
        } else {
          void qc.invalidateQueries({ queryKey: ['entitlements', 'personal'] });
        }
      }
    },
  });

  // Avenant 02 §10.1 : pour une ville, « déjà utilisé » dit « pour cette ville » (la clé commune
  // `billing.errors.TRIAL_ALREADY_USED` dit « pour ce compte », juste pour Caleb) ; le reste = `billing.errors.*`.
  function errMsg(err: unknown): string {
    if (nehemie && errorCode(err) === 'TRIAL_ALREADY_USED') return t('offers.trial.nehemie.errors.TRIAL_ALREADY_USED');
    return billingErrMsg(err, t);
  }

  if (!offers || !available || (nehemie && !localityId)) return null;
  const sm = size === 'sm';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, ...(sm ? { alignSelf: 'center' } : {}) }}>
      <Button
        variant="primary"
        size={sm ? 'sm' : undefined}
        iconL={<Icon name="check" size={sm ? 13 : 14} />}
        disabled={trialM.isPending}
        // Second clic pendant l'appel ignoré (bouton inactif) ; le serveur reste la vraie garde
        // (RG-ESS-09 ; ville : verrou de la ligne de ville, avenant 02 §3.4).
        onClick={() => {
          if (!trialM.isPending) trialM.mutate();
        }}
        style={{ justifyContent: 'center' }}
      >
        {trialM.isPending ? t('offers.trial.activating') : t(nehemie ? 'offers.trial.nehemie.button' : 'offers.trial.button')}
      </Button>
      <span style={{ color: 'var(--ink-500)', fontSize: sm ? 12 : 12.5, textAlign: sm ? 'left' : 'center' }}>
        {nehemie ? t('offers.trial.nehemie.hint', { city: cityName ?? '' }) : t('offers.trial.hint')}
      </span>
      {trialM.isError && <p style={{ margin: 0, color: 'var(--err)', fontSize: 13 }}>{errMsg(trialM.error)}</p>}
    </div>
  );
}
