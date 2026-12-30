import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Icon } from '../Icon';
import { Button, Field, Picker, Table, type Column } from '../ui';
import { grantTeamAdmin, listTeamAdmins, listTeams, revokeTeamAdmin, type OrgCity, type OrgDelegation, type OrgTeam } from '../../services/organisationApi';
import { DesignationSearch, Empty, FormModal, QueryBody, useFmtDate, useOrgMutation, type PersonChoice } from './shared';

/** Administrateurs d'équipe (contrat 29_12_2026/02 §6.3) — nommés par l'administrateur de la ville. */
export function TeamAdminsTab({ city }: { city: OrgCity }) {
  const { t } = useTranslation();
  const fmt = useFmtDate();
  const [adding, setAdding] = useState(false);
  const [revoking, setRevoking] = useState<OrgDelegation | null>(null);
  const adminsQ = useQuery({ queryKey: ['org', 'team-admins', city.id], queryFn: () => listTeamAdmins(city.id) });
  const teamsQ = useQuery({ queryKey: ['org', 'teams', city.id, false], queryFn: () => listTeams(city.id) });
  const teams = teamsQ.data ?? [];
  const revoke = useOrgMutation(() => revokeTeamAdmin(city.id, revoking!.id), t('org.saved'), () => setRevoking(null));
  const cols: Column<OrgDelegation>[] = [
    { label: t('common.name'), render: (d) => <span>{d.user.fullName}{d.user.username && <span style={{ color: 'var(--ink-500)' }}> · {d.user.username}</span>}</span> },
    { label: t('org.team'), render: (d) => d.team?.name ?? t('common.none') },
    { label: t('org.appointed'), render: (d) => [fmt(d.appointedAt), d.appointedByName].filter(Boolean).join(' · ') },
    { label: '', style: { width: 110 }, render: (d) => <Button size="sm" variant="ghost" onClick={() => setRevoking(d)}>{t('org.remove')}</Button> },
  ];
  return (
    <>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', marginBottom: 14 }}>
        <p className="section-sub" style={{ margin: 0 }}>{t('org.teamAdminsIntro')}</p>
        {teams.length > 0 && <Button variant="primary" iconL={<Icon name="plus" size={14} />} onClick={() => setAdding(true)}>{t('org.appointTeamAdmin')}</Button>}
      </div>
      <QueryBody query={adminsQ}>
        <div className="card" style={{ padding: 0 }}>
          <Table columns={cols} rows={(adminsQ.data ?? []).filter((d) => d.active)} zebra empty={<Empty title={t('org.noTeamAdmin')} text={teamsQ.isSuccess && teams.length === 0 ? t('org.teamAdminNeedsTeam') : undefined} />} />
        </div>
      </QueryBody>
      {adding && <AppointModal city={city} teams={teams} onClose={() => setAdding(false)} />}
      {revoking && (
        <FormModal title={t('org.removeTitle')} sub={revoking.team?.name} onClose={() => setRevoking(null)} onSubmit={() => revoke.mutate(undefined)} pending={revoke.isPending} danger submitLabel={t('org.remove')}>
          <p style={{ margin: 0 }}>{t('org.revokeText', { name: revoking.user.fullName })}</p>
        </FormModal>
      )}
    </>
  );
}

function AppointModal({ city, teams, onClose }: { city: OrgCity; teams: OrgTeam[]; onClose: () => void }) {
  const { t } = useTranslation();
  const [teamId, setTeamId] = useState(teams.length === 1 ? teams[0].id : '');
  const [person, setPerson] = useState<PersonChoice | null>(null);
  const save = useOrgMutation(() => grantTeamAdmin(city.id, teamId, person!.id), t('org.saved'), onClose);
  return (
    <FormModal title={t('org.appointTeamAdmin')} sub={city.name} onClose={onClose} onSubmit={() => save.mutate(undefined)} valid={!!teamId && !!person} pending={save.isPending} submitLabel={t('org.appoint')}>
      <Field label={t('org.team')}><Picker value={teamId} onChange={setTeamId} options={teams.map((x) => ({ id: x.id, label: x.name }))} placeholder={t('common.choose')} /></Field>
      <Field label={t('org.person')}><DesignationSearch city={city} value={person} onChange={setPerson} /></Field>
    </FormModal>
  );
}
