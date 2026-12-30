import { useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Icon } from '../components/Icon';
import { Field, Picker, TopBar } from '../components/ui';
import { AccountsTab } from '../components/organisation/AccountsTab';
import { AssembliesTab } from '../components/organisation/AssembliesTab';
import { AssemblySheet } from '../components/organisation/AssemblySheet';
import { FollowTab } from '../components/organisation/FollowTab';
import { CentresTab, QuartiersTab, TeamsTab } from '../components/organisation/LabelTabs';
import { TeamAdminsTab } from '../components/organisation/TeamAdminsTab';
import { Empty, QueryBody, administersCity } from '../components/organisation/shared';
import type { OrgCity } from '../services/organisationApi';
import { useOrganisationAccess } from '../utils/organisationAccess';

type Tab = 'assemblies' | 'accounts' | 'teams' | 'centres' | 'quartiers' | 'admins' | 'follow';

const TAB_ICON: Record<Tab, string> = {
  assemblies: 'unit',
  accounts: 'users',
  teams: 'hierarchy',
  centres: 'building',
  quartiers: 'locality',
  admins: 'shield',
  follow: 'bell',
};

/**
 * Onglets d'une ville, selon ce que le serveur dit pouvoir faire. L'administrateur de la ville voit équipes,
 * centres et quartiers même vides : c'est là qu'il crée les premiers.
 */
function tabsOf(city: OrgCity): Tab[] {
  const { manageCity, requestQuartier } = city.capabilities;
  const admin = administersCity(city);
  const tabs: [Tab, boolean][] = [
    ['assemblies', true],
    ['accounts', admin],
    ['teams', manageCity],
    ['centres', admin],
    ['quartiers', manageCity || requestQuartier],
    ['admins', manageCity],
    ['follow', true],
  ];
  return tabs.filter(([, on]) => on).map(([id]) => id);
}

/**
 * `/organisation?cityId=&tab=` — « Administration de la ville / de l'équipe » et vue Organisation
 * (JP 29/12, contrat 29_12_2026/02 §11.1 n°3). Ouverte aux administrateurs de ville et d'équipe quel que
 * soit leur rôle, et en lecture à qui voit déjà des assemblées d'une ville organisée. Absente ailleurs.
 */
export function OrganisationPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const [openId, setOpenId] = useState<string | null>(null);
  const { cities, citiesQ, visible } = useOrganisationAccess();

  if (citiesQ.isSuccess && !visible) return <Navigate to="/dashboard" replace />;

  const wanted = params.get('cityId');
  const city =
    cities.find((c) => c.id === wanted) ??
    cities.find((c) => c.hasTeams || c.hasCentres || c.hasQuartiers) ??
    cities[0] ??
    null;
  const tabs = city ? tabsOf(city) : [];
  const tab = tabs.find((x) => x === params.get('tab')) ?? 'assemblies';
  const go = (cityId: string, next: Tab) => {
    setOpenId(null);
    setParams({ cityId, tab: next }, { replace: true });
  };

  const title = city?.capabilities.manageCity
    ? t('org.adminCity')
    : city && administersCity(city)
      ? t('org.adminTeam')
      : t('nav.organisation');

  return (
    <>
      <TopBar title={title} crumbs={[t('common.brand'), t('nav.organisation'), ...(city ? [city.name] : [])]} />
      <div className="content">
        <QueryBody query={citiesQ}>
          {!city ? (
            <div className="card"><Empty title={t('org.noCity')} text={t('org.noCityHint')} /></div>
          ) : (
            <>
              {cities.length > 1 && (
                <Field label={t('common.locality')} style={{ maxWidth: 360, marginBottom: 16 }}>
                  <Picker value={city.id} onChange={(id) => go(id, tab)} options={cities.map((c) => ({ id: c.id, label: c.name }))} placeholder={t('common.choose')} />
                </Field>
              )}
              <div className="tabs" style={{ flexWrap: 'wrap' }}>
                {tabs.map((x) => (
                  <button key={x} type="button" className={`tab ${x === tab ? 'active' : ''}`} onClick={() => go(city.id, x)}>
                    <Icon name={TAB_ICON[x]} size={15} />
                    {t(`org.tabs.${x}`)}
                  </button>
                ))}
              </div>
              {/* `key` : filtres et fenêtres repartent de zéro en changeant de ville. */}
              <div key={city.id}>
                {tab === 'assemblies' && <AssembliesTab city={city} onOpen={setOpenId} />}
                {tab === 'accounts' && <AccountsTab city={city} />}
                {tab === 'teams' && <TeamsTab city={city} />}
                {tab === 'centres' && <CentresTab city={city} />}
                {tab === 'quartiers' && <QuartiersTab city={city} />}
                {tab === 'admins' && <TeamAdminsTab city={city} />}
                {tab === 'follow' && <FollowTab city={city} onOpen={setOpenId} />}
              </div>
              {openId && <AssemblySheet key={openId} id={openId} city={city} onClose={() => setOpenId(null)} />}
            </>
          )}
        </QueryBody>
      </div>
    </>
  );
}
