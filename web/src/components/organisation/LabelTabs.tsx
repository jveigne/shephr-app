import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Icon } from '../Icon';
import { Badge, Button, Field, IconButton, Input, Picker, Table, Toggle, type Column } from '../ui';
import {
  decideQuartier,
  listCentres,
  listQuartiers,
  listTeams,
  requestQuartier,
  saveCentre,
  saveQuartier,
  saveTeam,
  setLabelArchived,
  type CentreInput,
  type LabelKind,
  type OrgCentre,
  type OrgCity,
  type OrgQuartier,
  type OrgTeam,
  type TeamInput,
} from '../../services/organisationApi';
import { DesignationSearch, Empty, FormModal, PersonName, QueryBody, useOrgMutation, type PersonChoice } from './shared';

// Équipes, centres et quartiers d'une ville (contrat 29_12_2026/02 §6.4) : jamais supprimés, archivés.

type Label = { id: string; name: string };

function Toolbar({ archived, onArchived, children }: { archived: boolean; onArchived?: (v: boolean) => void; children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', marginBottom: 14 }}>
      {onArchived ? <Toggle checked={archived} onChange={onArchived} label={t('org.showArchived')} /> : <span />}
      {children}
    </div>
  );
}

function RowActions({ archived, name, onEdit, onArchive }: { archived: boolean; name: string; onEdit: () => void; onArchive: () => void }) {
  const { t } = useTranslation();
  if (archived) return <Button size="sm" onClick={onArchive}>{t('org.restore')}</Button>;
  return (
    <div className="row-actions">
      <IconButton icon={<Icon name="edit" size={15} />} title={t('common.edit')} aria-label={`${t('common.edit')} ${name}`} onClick={onEdit} />
      <IconButton icon={<Icon name="folder" size={15} />} title={t('org.archive')} aria-label={`${t('org.archive')} ${name}`} onClick={onArchive} />
    </div>
  );
}

function ArchiveModal({ city, kind, item, archived, onClose }: { city: OrgCity; kind: LabelKind; item: Label; archived: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const save = useOrgMutation(() => setLabelArchived(city.id, kind, item.id, !archived), t('org.saved'), onClose);
  return (
    <FormModal title={t(archived ? 'org.restore' : 'org.archive')} sub={item.name} onClose={onClose} onSubmit={() => save.mutate(undefined)} pending={save.isPending} submitLabel={t(archived ? 'org.restore' : 'org.archive')}>
      <p style={{ margin: 0 }}>{t(archived ? 'org.restoreText' : 'org.archiveText', { name: item.name })}</p>
    </FormModal>
  );
}

const nameCell = (x: Label & { archived: boolean }, archivedLabel: string) => (
  <span>
    <strong style={{ fontWeight: 500, color: 'var(--ink-900)' }}>{x.name}</strong>
    {x.archived && <> <Badge>{archivedLabel}</Badge></>}
  </span>
);

// ---------------------------------------------------------------- équipes

export function TeamsTab({ city }: { city: OrgCity }) {
  const { t } = useTranslation();
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState<OrgTeam | 'new' | null>(null);
  const [archiving, setArchiving] = useState<OrgTeam | null>(null);
  const teamsQ = useQuery({ queryKey: ['org', 'teams', city.id, archived], queryFn: () => listTeams(city.id, archived) });
  const { manageCity } = city.capabilities;
  const add = manageCity && (
    <Button variant="primary" iconL={<Icon name="plus" size={14} />} onClick={() => setEditing('new')}>{t('org.newTeam')}</Button>
  );
  const cols: Column<OrgTeam>[] = [
    { label: t('common.name'), render: (x) => nameCell(x, t('org.archived')) },
    { label: t('org.teamLeader'), render: (x) => (x.responsible ? <PersonName person={x.responsible} /> : t('common.none')) },
    { label: t('org.tabs.centres'), render: (x) => x.centreCount },
    { label: t('nav.unites'), render: (x) => x.assemblyCount },
    { label: '', style: { width: 110 }, render: (x) => manageCity && x.canManage && <RowActions archived={x.archived} name={x.name} onEdit={() => setEditing(x)} onArchive={() => setArchiving(x)} /> },
  ];
  return (
    <>
      <Toolbar archived={archived} onArchived={setArchived}>{add}</Toolbar>
      <QueryBody query={teamsQ}>
        <div className="card" style={{ padding: 0 }}>
          <Table columns={cols} rows={teamsQ.data ?? []} zebra empty={<Empty title={t('org.noTeam')} text={manageCity ? t('org.noTeamHint') : undefined} />} />
        </div>
      </QueryBody>
      {editing && <TeamModal city={city} team={editing === 'new' ? null : editing} nextOrder={Math.max(0, ...(teamsQ.data ?? []).map((x) => x.orderIndex)) + 1} onClose={() => setEditing(null)} />}
      {archiving && <ArchiveModal city={city} kind="teams" item={archiving} archived={archiving.archived} onClose={() => setArchiving(null)} />}
    </>
  );
}

function TeamModal({ city, team, nextOrder, onClose }: { city: OrgCity; team: OrgTeam | null; nextOrder: number; onClose: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(team?.name ?? '');
  const [order, setOrder] = useState(String(team?.orderIndex ?? nextOrder));
  const [responsible, setResponsible] = useState<PersonChoice | null>(team?.responsible ?? null);
  const save = useOrgMutation((body: TeamInput) => saveTeam(city.id, team?.id ?? null, body), t('org.saved'), onClose);
  return (
    <FormModal
      title={t(team ? 'org.editTeam' : 'org.newTeam')}
      sub={city.name}
      onClose={onClose}
      onSubmit={() => {
        const body: TeamInput = {};
        if (name.trim() !== team?.name) body.name = name.trim();
        if (Number(order) !== team?.orderIndex) body.orderIndex = Number(order);
        if ((responsible?.id ?? null) !== (team?.responsible?.id ?? null)) body.responsibleUserId = responsible?.id ?? null;
        save.mutate(body);
      }}
      valid={!!name.trim() && /^\d+$/.test(order)}
      pending={save.isPending}
      submitLabel={team ? undefined : t('common.create')}
    >
      <Field label={t('common.name')}><Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} autoFocus required /></Field>
      <Field label={t('org.order')}><Input type="number" min={0} value={order} onChange={(e) => setOrder(e.target.value)} /></Field>
      <Field label={t('org.teamLeader')} hint={t('org.responsibleHint')}><DesignationSearch city={city} value={responsible} onChange={setResponsible} /></Field>
    </FormModal>
  );
}

// ---------------------------------------------------------------- centres

export function CentresTab({ city }: { city: OrgCity }) {
  const { t } = useTranslation();
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState<OrgCentre | 'new' | null>(null);
  const [archiving, setArchiving] = useState<OrgCentre | null>(null);
  const { manageCity, manageTeamIds } = city.capabilities;
  const centresQ = useQuery({ queryKey: ['org', 'centres', city.id, archived], queryFn: () => listCentres(city.id, archived) });
  const teamsQ = useQuery({ queryKey: ['org', 'teams', city.id, false], queryFn: () => listTeams(city.id) });
  const teams = (teamsQ.data ?? []).filter((x) => manageCity || manageTeamIds.includes(x.id));
  const cols: Column<OrgCentre>[] = [
    { label: t('common.name'), render: (x) => nameCell(x, t('org.archived')) },
    { label: t('org.team'), render: (x) => x.team.name },
    { label: t('org.centreLeader'), render: (x) => (x.responsible ? <PersonName person={x.responsible} /> : t('common.none')) },
    { label: t('org.quartier'), render: (x) => x.quartier?.name ?? t('common.none') },
    { label: t('org.capacity'), render: (x) => x.capacity ?? t('common.none') },
    { label: t('nav.unites'), render: (x) => x.assemblyCount },
    { label: '', style: { width: 110 }, render: (x) => x.canManage && <RowActions archived={x.archived} name={x.name} onEdit={() => setEditing(x)} onArchive={() => setArchiving(x)} /> },
  ];
  return (
    <>
      <Toolbar archived={archived} onArchived={setArchived}>
        {teams.length > 0 && <Button variant="primary" iconL={<Icon name="plus" size={14} />} onClick={() => setEditing('new')}>{t('org.newCentre')}</Button>}
      </Toolbar>
      <QueryBody query={centresQ}>
        <div className="card" style={{ padding: 0 }}>
          <Table columns={cols} rows={centresQ.data ?? []} zebra empty={<Empty title={t('org.noCentre')} text={teamsQ.isSuccess && teams.length === 0 ? t('org.centreNeedsTeam') : undefined} />} />
        </div>
      </QueryBody>
      {editing && <CentreModal city={city} centre={editing === 'new' ? null : editing} teams={teams} onClose={() => setEditing(null)} />}
      {archiving && <ArchiveModal city={city} kind="centres" item={archiving} archived={archiving.archived} onClose={() => setArchiving(null)} />}
    </>
  );
}

function CentreModal({ city, centre, teams, onClose }: { city: OrgCity; centre: OrgCentre | null; teams: OrgTeam[]; onClose: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(centre?.name ?? '');
  const [teamId, setTeamId] = useState(centre?.team.id ?? (teams.length === 1 ? teams[0].id : ''));
  const [responsible, setResponsible] = useState<PersonChoice | null>(centre?.responsible ?? null);
  const [quartierId, setQuartierId] = useState(centre?.quartier?.id ?? '');
  const [capacity, setCapacity] = useState(centre?.capacity != null ? String(centre.capacity) : '');
  const quartiersQ = useQuery({ queryKey: ['org', 'quartiers', city.id, 'ACTIVE'], queryFn: () => listQuartiers(city.id) });
  const quartiers: Label[] = quartiersQ.data ?? [];
  const quartierOptions = centre?.quartier && !quartiers.some((x) => x.id === centre.quartier!.id) ? [centre.quartier, ...quartiers] : quartiers;
  const teamOptions: Label[] = centre && !teams.some((x) => x.id === centre.team.id) ? [centre.team, ...teams] : teams;
  const save = useOrgMutation((body: CentreInput) => saveCentre(city.id, centre?.id ?? null, body), t('org.saved'), onClose);
  /** Changer l'équipe d'un centre entraîne ses assemblées : administrateur de la ville seulement. */
  const teamLocked = !!centre && !city.capabilities.manageCity;
  const cap = capacity.trim() ? Number(capacity) : null;
  return (
    <FormModal
      title={t(centre ? 'org.editCentre' : 'org.newCentre')}
      sub={city.name}
      onClose={onClose}
      onSubmit={() => {
        const body: CentreInput = {};
        if (name.trim() !== centre?.name) body.name = name.trim();
        if (teamId !== centre?.team.id) body.teamId = teamId;
        if ((responsible?.id ?? null) !== (centre?.responsible?.id ?? null)) body.responsibleUserId = responsible?.id ?? null;
        if ((quartierId || null) !== (centre?.quartier?.id ?? null)) body.quartierId = quartierId || null;
        if (cap !== (centre?.capacity ?? null)) body.capacity = cap;
        save.mutate(body);
      }}
      valid={!!name.trim() && !!teamId && (cap == null || (Number.isInteger(cap) && cap > 0))}
      pending={save.isPending}
      submitLabel={centre ? undefined : t('common.create')}
    >
      <Field label={t('common.name')}><Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} autoFocus required /></Field>
      <Field label={t('org.team')} hint={centre && !teamLocked ? t('org.centreTeamHint') : undefined}>
        <Picker value={teamId} onChange={setTeamId} options={teamOptions.map((x) => ({ id: x.id, label: x.name }))} placeholder={t('common.choose')} disabled={teamLocked} />
      </Field>
      <Field label={t('org.centreLeader')} hint={t('org.responsibleHint')}><DesignationSearch city={city} value={responsible} onChange={setResponsible} /></Field>
      {quartierOptions.length > 0 && (
        <Field label={t('org.quartier')} hint={t('common.optional')}>
          <Picker value={quartierId} onChange={setQuartierId} options={[{ id: '', label: t('common.noneOption') }, ...quartierOptions.map((x) => ({ id: x.id, label: x.name }))]} placeholder={t('common.choose')} />
        </Field>
      )}
      <Field label={t('org.capacity')} hint={t('common.optional')}><Input type="number" min={1} value={capacity} onChange={(e) => setCapacity(e.target.value)} /></Field>
    </FormModal>
  );
}

// ---------------------------------------------------------------- quartiers

export function QuartiersTab({ city }: { city: OrgCity }) {
  const { t } = useTranslation();
  const { manageCity, requestQuartier: canRequest } = city.capabilities;
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState<OrgQuartier | 'new' | null>(null);
  const [archiving, setArchiving] = useState<OrgQuartier | null>(null);
  const [deciding, setDeciding] = useState<OrgQuartier | null>(null);
  const status = archived ? 'ARCHIVED' : 'ACTIVE';
  const listQ = useQuery({ queryKey: ['org', 'quartiers', city.id, status], queryFn: () => listQuartiers(city.id, status) });
  const requestedQ = useQuery({ queryKey: ['org', 'quartiers', city.id, 'REQUESTED'], queryFn: () => listQuartiers(city.id, 'REQUESTED') });
  const rejectedQ = useQuery({ queryKey: ['org', 'quartiers', city.id, 'REJECTED'], queryFn: () => listQuartiers(city.id, 'REJECTED'), enabled: !manageCity });
  const requests = [...(requestedQ.data ?? []), ...(rejectedQ.data ?? [])];

  const cols: Column<OrgQuartier>[] = [
    { label: t('common.name'), render: (x) => nameCell({ ...x, archived }, t('org.archived')) },
    { label: t('nav.unites'), render: (x) => x.assemblyCount },
    { label: '', style: { width: 110 }, render: (x) => manageCity && <RowActions archived={archived} name={x.name} onEdit={() => setEditing(x)} onArchive={() => setArchiving(x)} /> },
  ];
  const requestCols: Column<OrgQuartier>[] = [
    { label: t('common.name'), render: (x) => x.name },
    { label: t('org.requestedBy'), render: (x) => x.requestedBy?.fullName ?? t('common.none') },
    {
      label: t('common.status'),
      render: (x) => (
        <span>
          <Badge tone={x.status === 'REJECTED' ? 'err' : 'warn'}>{t(`org.quartierStatus.${x.status}`)}</Badge>
          {x.decisionComment && <span style={{ color: 'var(--ink-500)' }}> {x.decisionComment}</span>}
        </span>
      ),
    },
    { label: '', style: { width: 110 }, render: (x) => manageCity && x.status === 'REQUESTED' && <Button size="sm" onClick={() => setDeciding(x)}>{t('org.decide')}</Button> },
  ];

  return (
    <>
      <Toolbar archived={archived} onArchived={manageCity ? setArchived : undefined}>
        {(manageCity || canRequest) && (
          <Button variant="primary" iconL={<Icon name="plus" size={14} />} onClick={() => setEditing('new')}>{t(manageCity ? 'org.newQuartier' : 'org.requestQuartier')}</Button>
        )}
      </Toolbar>
      {requestedQ.isError && <p className="err">{t('org.loadFailed')}</p>}
      {requests.length > 0 && (
        <section style={{ marginBottom: 20 }}>
          <h2 style={{ margin: '0 0 8px', fontFamily: 'var(--font-serif)', fontWeight: 500, fontSize: 18, color: 'var(--green-800)' }}>{t(manageCity ? 'org.quartierRequests' : 'org.myQuartierRequests')}</h2>
          <div className="card" style={{ padding: 0 }}><Table columns={requestCols} rows={requests} /></div>
        </section>
      )}
      <QueryBody query={listQ}>
        <div className="card" style={{ padding: 0 }}><Table columns={cols} rows={listQ.data ?? []} zebra empty={<Empty title={t('org.noQuartier')} />} /></div>
      </QueryBody>
      {editing && <QuartierModal city={city} quartier={editing === 'new' ? null : editing} asRequest={!manageCity} onClose={() => setEditing(null)} />}
      {archiving && <ArchiveModal city={city} kind="quartiers" item={archiving} archived={archived} onClose={() => setArchiving(null)} />}
      {deciding && <DecisionModal city={city} quartier={deciding} onClose={() => setDeciding(null)} />}
    </>
  );
}

function QuartierModal({ city, quartier, asRequest, onClose }: { city: OrgCity; quartier: OrgQuartier | null; asRequest: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(quartier?.name ?? '');
  const save = useOrgMutation(
    () => (asRequest ? requestQuartier(city.id, name.trim()) : saveQuartier(city.id, quartier?.id ?? null, name.trim())),
    t(asRequest ? 'org.requestSent' : 'org.saved'),
    onClose,
  );
  return (
    <FormModal title={t(quartier ? 'org.editQuartier' : asRequest ? 'org.requestQuartier' : 'org.newQuartier')} sub={city.name} onClose={onClose} onSubmit={() => save.mutate(undefined)} valid={!!name.trim()} pending={save.isPending} submitLabel={asRequest ? t('org.sendRequest') : undefined}>
      {asRequest && <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-600)' }}>{t('org.requestQuartierText')}</p>}
      <Field label={t('common.name')}><Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} autoFocus required /></Field>
    </FormModal>
  );
}

function DecisionModal({ city, quartier, onClose }: { city: OrgCity; quartier: OrgQuartier; onClose: () => void }) {
  const { t } = useTranslation();
  const [approve, setApprove] = useState(true);
  const [name, setName] = useState(quartier.name);
  const [comment, setComment] = useState('');
  const save = useOrgMutation(
    () => decideQuartier(city.id, quartier.id, { approve, name: approve ? name.trim() : undefined, comment: comment.trim() || undefined }),
    t('org.saved'),
    onClose,
  );
  return (
    <FormModal title={t('org.decide')} sub={quartier.requestedBy ? `${quartier.name} · ${quartier.requestedBy.fullName}` : quartier.name} onClose={onClose} onSubmit={() => save.mutate(undefined)} valid={!approve || !!name.trim()} pending={save.isPending} submitLabel={t(approve ? 'org.approve' : 'org.reject')} danger={!approve}>
      <div style={{ display: 'flex', gap: 8 }}>
        <Button variant={approve ? 'primary' : 'secondary'} aria-pressed={approve} onClick={() => setApprove(true)}>{t('org.approve')}</Button>
        <Button variant={approve ? 'secondary' : 'danger'} aria-pressed={!approve} onClick={() => setApprove(false)}>{t('org.reject')}</Button>
      </div>
      {approve && <Field label={t('common.name')}><Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} required /></Field>}
      <Field label={t('org.comment')} hint={t('common.optional')}><textarea className="textarea" rows={3} maxLength={300} value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
    </FormModal>
  );
}
