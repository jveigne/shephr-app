import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../hooks/useAuth';
import { isOrgDelegate } from '../services/authApi';
import { listOrgCities, type OrgCity } from '../services/organisationApi';

const administers = (c: OrgCity) => c.capabilities.manageCity || c.capabilities.manageTeamIds.length > 0;

/**
 * Entrée « Organisation » — JP 29/12, contrat 29_12_2026/02 §11.1 n°3. Visible pour un administrateur de
 * ville ou d'équipe, pour le superAdmin, ou si une ville du compte a une équipe, un centre ou un quartier.
 * Une ville qui n'utilise rien de tout cela (Paris) ne voit ni entrée de menu ni règle nouvelle.
 */
export function useOrganisationAccess() {
  const { me, isAuthenticated, canAccessWeb } = useAuth();
  const all = me?.superAdmin === true;
  const citiesQ = useQuery({
    queryKey: ['org', 'cities', all],
    queryFn: () => listOrgCities(all),
    enabled: isAuthenticated && canAccessWeb,
    retry: false,
  });
  const cities = (citiesQ.data ?? []).filter(
    (c) => administers(c) || c.hasTeams || c.hasCentres || c.hasQuartiers,
  );
  return { cities, citiesQ, visible: all || isOrgDelegate(me) || cities.length > 0 };
}
