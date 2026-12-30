import { useCallback, useMemo } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { isAttachedAccount } from '@/services/authApi';
import { citiesFromParts, fetchCityParts, type CityEntry, type CityParts } from '@/utils/cityFollowUp';
import { useOffersEnabled } from '@/services/offersSwitch';
import { useEntitlementsChanged } from '@/hooks/useEntitlementsChanged';
import { readOwned } from '@/services/offline/ownedStore';
import { LEAD_AGE_MID, LEAD_HOME_CITIES, useLeadResource } from '@/services/offline/leadCache';

/**
 * Entrée « Suivi de la ville » (JP 28/10) : villes de `/study/localities` ∪ `/assembly/localities`
 * ∪ `/teaching/localities` (D-FIN-08, JP 06/11), relues à chaque retour sur l'écran. La liste est vide pour un membre et pour un dirigeant d'unité
 * (D-ABO-21 / RG-ABO-22) : l'entrée ne leur apparaît jamais. Ne dépend PAS du catalogue d'étude.
 *
 * <p>D-HL-37 (JP 08/12, lot OFF-6) : LOCAL D'ABORD — les listes gardées (`lead.home.cities`, écrites aussi par la tâche
 * `lead.pack`) s'affichent tout de suite, puis se revalident si le réseau est là. Une panne ne remet JAMAIS la liste à
 * `[]` : rien n'est écrit sans au moins une réponse 200, et une liste en panne garde sa partie (cas L12).
 */
export interface CityFollowUpState {
  cities: CityEntry[];
  reload: () => Promise<void>;
  savedAt: string | null;
  /** Vrai quand une liste (gardée ou reçue) est connue — faux pendant la toute première lecture. */
  known: boolean;
  loading: boolean;
  /** Dernier échec de relecture (n'efface jamais la liste gardée). */
  error: unknown | null;
}

export function useCityFollowUp(): CityFollowUpState {
  const { me, hasAssembly } = useAuth();
  const enabled = !!me && isAttachedAccount(me);
  const ownerId = me?.id ?? null;

  const fetcher = useCallback(
    async ({ timeout }: { timeout: number }): Promise<CityParts> => {
      const previous = ownerId ? (await readOwned<CityParts>(ownerId, LEAD_HOME_CITIES))?.value : null;
      const { parts, answered, failure } = await fetchCityParts(hasAssembly, previous, { timeout });
      if (!answered && failure) throw failure;
      return parts;
    },
    [hasAssembly, ownerId],
  );

  const res = useLeadResource<CityParts>(enabled ? LEAD_HOME_CITIES : null, fetcher, { maxAgeMs: LEAD_AGE_MID });
  // JP 29/12 : `offers` entre dans le calcul (`mergeCities` ouvre tout quand les offres sont coupées).
  const offers = useOffersEnabled();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const cities = useMemo(() => (enabled ? citiesFromParts(res.data) : []), [enabled, res.data, offers]);
  const { refresh } = res;

  // D-ESS-16 (JP 30/11, avenant 02 §8.1) : année offerte Néhémie activée → cadenas / pastille « Offre
  // Néhémie » de la tuile d'accueil et de l'entrée de l'étude mis à jour sans relancer l'app.
  useEntitlementsChanged(() => {
    void refresh();
  });

  return {
    cities,
    reload: refresh,
    savedAt: res.savedAt,
    known: enabled && res.data !== null,
    loading: enabled && res.loading,
    error: enabled ? res.error : null,
  };
}
