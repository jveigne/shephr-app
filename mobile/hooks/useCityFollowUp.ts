import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useAuth } from '@/contexts/AuthContext';
import { isAttachedAccount } from '@/services/authApi';
import { loadCityFollowUp, type CityEntry } from '@/utils/cityFollowUp';
import { useEntitlementsChanged } from '@/hooks/useEntitlementsChanged';

/**
 * Entrée « Suivi de la ville » (JP 28/10) : villes de `/study/localities` ∪ `/assembly/localities`
 * ∪ `/teaching/localities` (D-FIN-08, JP 06/11), relues à chaque retour sur l'écran. La liste est vide pour un membre et pour un dirigeant d'unité
 * (D-ABO-21 / RG-ABO-22) : l'entrée ne leur apparaît jamais. Ne dépend PAS du catalogue d'étude.
 */
export function useCityFollowUp(): { cities: CityEntry[]; reload: () => Promise<void> } {
  const { me, hasAssembly } = useAuth();
  const [cities, setCities] = useState<CityEntry[]>([]);
  const enabled = !!me && isAttachedAccount(me);

  const reload = useCallback(async () => {
    if (!enabled) {
      setCities([]);
      return;
    }
    setCities(await loadCityFollowUp(hasAssembly));
  }, [enabled, hasAssembly]);

  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );
  // D-ESS-16 (JP 30/11, avenant 02 §8.1) : année offerte Néhémie activée → cadenas / pastille « Offre
  // Néhémie » de la tuile d'accueil et de l'entrée de l'étude mis à jour sans relancer l'app.
  useEntitlementsChanged(() => {
    void reload();
  });

  return { cities, reload };
}
