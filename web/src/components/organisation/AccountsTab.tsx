import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Icon } from '../Icon';
import { Badge, Button, Drawer, Field, Input, Pagination, Picker, Select, Table, Toggle, type Column } from '../ui';
import { CountryDialPicker } from '../CountryDialPicker';
import { useToast } from '../Toast';
import { DIAL_COUNTRIES } from '../../constants/dialCodes';
import type { ModuleRole, PastoralTitle } from '../../services/authApi';
import {
  createAccount,
  listAccounts,
  listAllCityAssemblies,
  listSupervisorCandidates,
  listTeams,
  resetAccountPassword,
  setAccountActive,
  suggestUsername,
  updateAccount,
  type AccountFilter,
  type CoLeaderRole,
  type CreateAccountRequest,
  type GrantableRole,
  type LeaderKind,
  type OrgAccount,
  type OrgAssembly,
  type OrgCity,
  type Ref,
  type UpdateAccountRequest,
} from '../../services/organisationApi';
import { Check } from './AssemblySheet';
import { CredentialsModal, type Credentials } from './CredentialsModal';
import {
  CoRoleFields,
  Empty,
  FormModal,
  PersonName,
  PersonSearch,
  QueryBody,
  TitleSelect,
  coRoleValid,
  errMsg,
  useDebounced,
  useOrgMutation,
  type PersonChoice,
} from './shared';

const PER_PAGE = 25;
const GRANTABLE: GrantableRole[] = ['MEMBRE', 'DIRIGEANT_UNITE', 'DIRIGEANT'];
const isoOfDial = (dial: string | null) => DIAL_COUNTRIES.find((c) => c.dial === dial)?.iso ?? '';
const dialOfIso = (iso: string) => DIAL_COUNTRIES.find((c) => c.iso === iso)?.dial;

/** Comptes de la ville ou de l'équipe — contrat 29_12_2026/02 §6.8. Réservé aux administrateurs. */
export function AccountsTab({ city }: { city: OrgCity }) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [team, setTeam] = useState('');
  const [role, setRole] = useState<ModuleRole | ''>('');
  const [title, setTitle] = useState<PastoralTitle | ''>('');
  const [active, setActive] = useState(true);
  const [unattached, setUnattached] = useState(false);
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [credentials, setCredentials] = useState<Credentials | null>(null);
  const q = useDebounced(text.trim());
  useEffect(() => setPage(0), [q, team, role, title, active, unattached]);

  const teamsQ = useQuery({ queryKey: ['org', 'teams', city.id, false], queryFn: () => listTeams(city.id), enabled: city.hasTeams });
  const teams = (teamsQ.data ?? []).filter((x) => city.capabilities.manageCity || city.capabilities.manageTeamIds.includes(x.id));
  const filter: AccountFilter = {
    q: q || undefined,
    teamId: team || undefined,
    role: role || undefined,
    title: title || undefined,
    active,
    unattached: unattached || undefined,
    page,
    size: PER_PAGE,
  };
  const accountsQ = useQuery({ queryKey: ['org', 'accounts', city.id, filter], queryFn: () => listAccounts(city.id, filter) });

  const cols: Column<OrgAccount>[] = [
    {
      label: t('common.name'),
      render: (a) => (
        <span>
          <strong style={{ fontWeight: 500, color: 'var(--ink-900)' }}>{a.fullName}</strong>
          {a.pastoralTitle && <span style={{ color: 'var(--ink-500)' }}> · {t(`org.title.${a.pastoralTitle}`)}</span>}
          {a.mustChangePassword && <> <Badge tone="warn">{t('org.account.provisional')}</Badge></>}
        </span>
      ),
    },
    { label: t('org.credentials.username'), render: (a) => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>{a.username ?? t('common.none')}</span> },
    { label: t('org.account.phone'), render: (a) => phoneOf(a) || t('common.none') },
    { label: t('org.account.role'), render: (a) => (a.role ? t(`roles.${a.role}`) : t('common.none')) },
    { label: t('common.unit'), render: (a) => a.assembly?.name ?? <Badge>{t('org.account.unattached')}</Badge> },
    ...(city.hasTeams ? [{ label: t('org.team'), render: (a: OrgAccount) => a.team?.name ?? t('common.none') }] : []),
  ];

  return (
    <>
      <div className="filters">
        <Field label={t('common.searchLabel')} style={{ minWidth: 220, flex: 1 }}>
          <Input value={text} onChange={(e) => setText(e.target.value)} icon={<Icon name="search" size={14} />} placeholder={t('org.personSearch')} />
        </Field>
        {city.hasTeams && (
          <Field label={t('org.team')}>
            <Select value={team} onChange={(e) => setTeam(e.target.value)}>
              <option value="">{t('common.allFem')}</option>
              {teams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label={t('org.account.role')}>
          <Select value={role} onChange={(e) => setRole(e.target.value as ModuleRole | '')}>
            <option value="">{t('common.all')}</option>
            {(['MEMBRE', 'DIRIGEANT_UNITE', 'DIRIGEANT', 'DIRIGEANT_SENIOR', 'DIRIGEANT_COORDINATEUR'] as const).map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
          </Select>
        </Field>
        <Field label={t('org.title.label')}><TitleSelect value={title} onChange={setTitle} noneLabel={t('common.all')} /></Field>
        <Field label={t('org.account.unattached')}><Toggle checked={unattached} onChange={setUnattached} label={t(unattached ? 'common.yes' : 'common.no')} /></Field>
        <Field label={t('common.status')}><Toggle checked={active} onChange={setActive} label={t(active ? 'common.active' : 'common.inactive')} /></Field>
        <div className="right">
          <Button variant="primary" iconL={<Icon name="plus" size={14} />} onClick={() => setCreating(true)}>{t('org.account.create')}</Button>
        </div>
      </div>

      <QueryBody query={accountsQ}>
        <div className="card" style={{ padding: 0, marginTop: 16 }}>
          <Table columns={cols} rows={accountsQ.data?.content ?? []} onRowClick={(a) => setOpenId(a.id)} zebra empty={<Empty title={t('org.account.none')} />} />
          {(accountsQ.data?.totalElements ?? 0) > 0 && (
            <Pagination page={page + 1} pageCount={accountsQ.data!.totalPages} total={accountsQ.data!.totalElements} perPage={PER_PAGE} onPage={(p) => setPage(p - 1)} />
          )}
        </div>
      </QueryBody>

      {openId && (
        <AccountDrawer
          key={openId}
          city={city}
          account={accountsQ.data?.content.find((a) => a.id === openId) ?? null}
          onClose={() => setOpenId(null)}
          onCredentials={setCredentials}
          locked={credentials != null}
        />
      )}
      {creating && (
        <CreateAccountModal
          city={city}
          teams={teams}
          onClose={() => setCreating(false)}
          onCreated={(c) => {
            setCreating(false);
            setCredentials(c);
          }}
        />
      )}
      {credentials && <CredentialsModal value={credentials} onClose={() => setCredentials(null)} />}
    </>
  );
}

const phoneOf = (a: OrgAccount) => [a.countryCode, a.phoneNumber].filter(Boolean).join(' ');

function AccountDrawer({
  city,
  account,
  onClose,
  onCredentials,
  locked,
}: {
  city: OrgCity;
  account: OrgAccount | null;
  onClose: () => void;
  onCredentials: (c: Credentials) => void;
  locked: boolean;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { push } = useToast();
  // Un compte modifié peut sortir du filtre courant : on garde la dernière version reçue.
  const [a, setA] = useState(account);
  useEffect(() => { if (account) setA(account); }, [account]);
  const [dialog, setDialog] = useState<'edit' | 'reset' | 'active' | null>(null);
  const [resetting, setResetting] = useState(false);
  const activeM = useOrgMutation((next: boolean) => setAccountActive(city.id, a!.id, next), t('org.saved'), (r) => { setA(r); setDialog(null); });
  if (!a) return null;

  // Hors react-query à dessein : la réponse porte un mot de passe, elle ne doit entrer dans aucun cache.
  const reset = async () => {
    setResetting(true);
    try {
      const { provisionalPassword } = await resetAccountPassword(city.id, a.id);
      setDialog(null);
      onCredentials({ fullName: a.fullName, username: a.username ?? a.email ?? '', password: provisionalPassword });
      void qc.invalidateQueries({ queryKey: ['org', 'accounts'] });
    } catch (err) {
      push({ kind: 'error', title: t('org.refused'), msg: errMsg(err, t('common.retryLater')) });
    } finally {
      setResetting(false);
    }
  };

  const rows: [string, string | null | undefined][] = [
    [t('org.credentials.username'), a.username],
    [t('org.account.phone'), phoneOf(a)],
    [t('common.email'), a.email],
    [t('org.account.role'), a.role && t(`roles.${a.role}`)],
    [t('org.title.label'), a.pastoralTitle && t(`org.title.${a.pastoralTitle}`)],
    [t('common.unit'), a.assembly?.name ?? t('org.account.unattached')],
    [t('org.team'), a.team?.name],
    [t('org.account.supervisor'), a.supervisor?.fullName],
    [t('org.account.leads'), a.leads.map((l) => `${l.assembly.name} (${t(l.kind === 'PRINCIPAL' ? 'org.principal' : 'org.coLeader')})`).join(', ')],
    [t('org.account.responsibleOf'), a.responsibleOf.map((r) => r.name).join(', ')],
    [t('org.account.units'), a.units.map((u) => u.name).join(', ')],
    [t('org.account.coordinates'), a.cityCoordinator ? city.name : null],
  ];

  return (
    <>
      <Drawer
        open
        onClose={() => { if (!dialog && !locked) onClose(); }}
        title={a.fullName}
        sub={t(a.active ? 'common.active' : 'common.inactive')}
        footer={
          a.canAdminister && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <Button variant="ghost" onClick={() => setDialog('active')}>{t(a.active ? 'org.account.deactivate' : 'org.account.reactivate')}</Button>
              {a.active && <Button onClick={() => setDialog('reset')}>{t('org.account.reset')}</Button>}
              <Button variant="primary" onClick={() => setDialog('edit')}>{t('common.edit')}</Button>
            </div>
          )
        }
      >
        {a.mustChangePassword && <p style={{ marginTop: 0 }}><Badge tone="warn">{t('org.account.provisional')}</Badge></p>}
        <dl style={{ margin: 0, display: 'grid', gap: 10, fontSize: 14 }}>
          {rows.filter(([, v]) => v).map(([k, v]) => (
            <div key={k}>
              <dt style={{ color: 'var(--ink-500)', fontSize: 12.5 }}>{k}</dt>
              <dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{v}</dd>
            </div>
          ))}
        </dl>
        {!a.canAdminister && <p className="hint" style={{ marginTop: 18 }}>{t('org.account.protected')}</p>}
      </Drawer>
      {dialog === 'edit' && <EditAccountModal city={city} account={a} onClose={() => setDialog(null)} onSaved={(r) => { setA(r); setDialog(null); }} />}
      {dialog === 'reset' && (
        <FormModal title={t('org.account.reset')} sub={a.fullName} onClose={() => setDialog(null)} onSubmit={() => void reset()} pending={resetting} submitLabel={t('org.account.reset')}>
          <p style={{ margin: 0 }}>{t('org.account.resetText')}</p>
        </FormModal>
      )}
      {dialog === 'active' && (
        <FormModal
          title={t(a.active ? 'org.account.deactivate' : 'org.account.reactivate')}
          sub={a.fullName}
          onClose={() => setDialog(null)}
          onSubmit={() => activeM.mutate(!a.active)}
          pending={activeM.isPending}
          danger={a.active}
          submitLabel={t(a.active ? 'org.account.deactivate' : 'org.account.reactivate')}
        >
          <p style={{ margin: 0 }}>{t(a.active ? 'org.account.deactivateText' : 'org.account.reactivateText')}</p>
        </FormModal>
      )}
    </>
  );
}

/** Assemblées où l'administrateur peut placer quelqu'un : celles de la ville, ou de ses équipes seulement. */
function usePlacements(city: OrgCity): { assemblies: OrgAssembly[]; error: unknown } {
  const query = useQuery({
    queryKey: ['org', 'assemblies', city.id, 'placements'],
    queryFn: () => listAllCityAssemblies(city.id, { status: ['ACTIVE'] }),
  });
  const { manageCity, manageTeamIds } = city.capabilities;
  const assemblies = useMemo(
    () => (query.data ?? []).filter((a) => manageCity || (a.team != null && manageTeamIds.includes(a.team.id))),
    [query.data, manageCity, manageTeamIds],
  );
  return { assemblies, error: query.error };
}

const assemblyOption = (a: OrgAssembly) => ({ id: a.id, label: a.name, sub: [a.team?.name, a.quartier?.name].filter(Boolean).join(' · ') || undefined });

function UnitsField({ units, value, onChange }: { units: Ref[]; value: string[]; onChange: (ids: string[]) => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const shown = units.filter((u) => u.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Field label={t('org.account.units')} hint={t('org.account.unitsHint')}>
      {units.length > 8 && <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('common.search')} style={{ marginBottom: 6 }} />}
      <div style={{ maxHeight: 190, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 'var(--radius)', padding: 10, display: 'grid', gap: 8 }}>
        {shown.length === 0 && <span className="hint">{t('ui.noResult')}</span>}
        {shown.map((u) => (
          <Check key={u.id} label={u.name} checked={value.includes(u.id)} onChange={(on) => onChange(on ? [...value, u.id] : value.filter((x) => x !== u.id))} />
        ))}
      </div>
    </Field>
  );
}

function SupervisorSearch({ city, teamId, value, onChange }: { city: OrgCity; teamId?: string; value: PersonChoice | null; onChange: (p: PersonChoice | null) => void }) {
  const { t } = useTranslation();
  return (
    <Field label={t('org.account.supervisor')} hint={t('common.optional')}>
      <PersonSearch
        value={value}
        onChange={onChange}
        cacheKey={['supervisor', city.id, teamId]}
        search={async (q) =>
          (await listSupervisorCandidates(city.id, q, teamId)).map((p) => ({
            id: p.id,
            fullName: p.fullName,
            sub: p.pastoralTitle ? t(`org.title.${p.pastoralTitle}`) : undefined,
          }))
        }
      />
    </Field>
  );
}

function CreateAccountModal({
  city,
  teams,
  onClose,
  onCreated,
}: {
  city: OrgCity;
  teams: Ref[];
  onClose: () => void;
  onCreated: (c: Credentials) => void;
}) {
  const { t } = useTranslation();
  const { push } = useToast();
  const qc = useQueryClient();
  const { manageCity } = city.capabilities;
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  /** `null` = l'identifiant suit la proposition du serveur. */
  const [ownUsername, setOwnUsername] = useState<string | null>(null);
  const [iso, setIso] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<GrantableRole>('MEMBRE');
  const [title, setTitle] = useState<PastoralTitle | ''>('');
  const [supervisor, setSupervisor] = useState<PersonChoice | null>(null);
  const [assemblyId, setAssemblyId] = useState('');
  const [leadership, setLeadership] = useState<LeaderKind | ''>('');
  const [coRole, setCoRole] = useState<CoLeaderRole | ''>('');
  const [coRoleLabel, setCoRoleLabel] = useState('');
  const [unitIds, setUnitIds] = useState<string[]>([]);
  const [coordinates, setCoordinates] = useState(false);
  const [teamId, setTeamId] = useState('');
  const [pending, setPending] = useState(false);

  const { assemblies, error } = usePlacements(city);
  const names = useDebounced(JSON.stringify([firstName.trim(), lastName.trim()]));
  const [first, last] = JSON.parse(names) as [string, string];
  const suggestionQ = useQuery({
    queryKey: ['org', 'username', city.id, first, last],
    queryFn: () => suggestUsername(city.id, first, last),
    enabled: !!first && !!last && ownUsername == null,
    staleTime: 0,
  });
  const username = ownUsername ?? (firstName.trim() && lastName.trim() ? suggestionQ.data?.username ?? '' : '');

  const leading = role !== 'MEMBRE' && !!assemblyId;
  const askTeam = !manageCity && teams.length > 1 && !assemblyId;
  const valid =
    !!firstName.trim() &&
    !!lastName.trim() &&
    (!phone.trim() || !!iso) &&
    (role !== 'DIRIGEANT_UNITE' || (!!assemblyId && !!leadership)) &&
    (role !== 'DIRIGEANT' || unitIds.length > 0 || coordinates) &&
    (!leading || leadership !== 'CO_LEADER' || coRoleValid(coRole, coRoleLabel)) &&
    (!askTeam || !!teamId);

  // Hors react-query à dessein : la réponse porte le mot de passe provisoire.
  const submit = async () => {
    const body: CreateAccountRequest = {
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      // Proposition non retouchée : le serveur la recalcule, sans course avec un homonyme créé entre-temps.
      username: ownUsername?.trim().toLowerCase() || undefined,
      phoneNumber: phone.trim() || undefined,
      countryCode: phone.trim() ? dialOfIso(iso) : undefined,
      email: email.trim() || undefined,
      role,
      pastoralTitle: title || undefined,
      supervisorId: supervisor?.id,
      assemblyId: assemblyId || undefined,
      ...(leading && leadership ? { leadership } : {}),
      ...(leading && leadership === 'CO_LEADER' && coRole ? { coRole, coRoleLabel: coRole === 'AUTRE' ? coRoleLabel.trim() : undefined } : {}),
      ...(role === 'DIRIGEANT' ? { unitIds, coordinatesCity: coordinates } : {}),
      teamId: askTeam ? teamId : undefined,
    };
    setPending(true);
    try {
      const res = await createAccount(city.id, body);
      void qc.invalidateQueries({ queryKey: ['org'] });
      onCreated({ fullName: res.account.fullName, username: res.account.username ?? '', password: res.provisionalPassword });
    } catch (err) {
      push({ kind: 'error', title: t('org.refused'), msg: errMsg(err, t('common.retryLater')) });
      setPending(false);
    }
  };

  return (
    <FormModal title={t('org.account.create')} sub={city.name} size="lg" onClose={onClose} onSubmit={() => void submit()} valid={valid} pending={pending} submitLabel={t('common.create')}>
      <div className="form-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14 }}>
        <Field label={t('org.account.firstName')}><Input value={firstName} onChange={(e) => setFirstName(e.target.value)} autoComplete="off" autoFocus required /></Field>
        <Field label={t('org.account.lastName')}><Input value={lastName} onChange={(e) => setLastName(e.target.value)} autoComplete="off" required /></Field>
      </div>
      <Field label={t('org.credentials.username')} hint={t('org.account.usernameHint')}>
        <Input value={username} onChange={(e) => setOwnUsername(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />
      </Field>
      <PhoneFields iso={iso} phone={phone} onIso={setIso} onPhone={setPhone} />
      <Field label={t('common.email')} hint={t('common.optional')}><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" /></Field>
      <Field label={t('org.title.label')} hint={t('org.title.hint')}><TitleSelect value={title} onChange={setTitle} /></Field>
      <Field label={t('org.account.role')} hint={t(`org.account.roleHint.${role}`)}>
        <Select value={role} onChange={(e) => { setRole(e.target.value as GrantableRole); setLeadership(''); }}>
          {GRANTABLE.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
        </Select>
      </Field>
      <Field label={t('common.unit')} hint={role === 'DIRIGEANT_UNITE' ? undefined : t('common.optional')}>
        <Picker value={assemblyId} onChange={setAssemblyId} options={[{ id: '', label: t('common.noneOption') }, ...assemblies.map(assemblyOption)]} placeholder={t('common.choose')} />
        {error != null && <span className="err">{t('org.loadFailed')}</span>}
      </Field>
      {leading && (
        <Field label={t('org.account.leadership')} hint={role === 'DIRIGEANT' ? t('common.optional') : undefined}>
          <Select value={leadership} onChange={(e) => setLeadership(e.target.value as LeaderKind | '')}>
            <option value="">{t('common.choose')}</option>
            <option value="PRINCIPAL">{t('org.principal')}</option>
            <option value="CO_LEADER">{t('org.coLeader')}</option>
          </Select>
        </Field>
      )}
      {leading && leadership === 'CO_LEADER' && <CoRoleFields role={coRole} label={coRoleLabel} onRole={setCoRole} onLabel={setCoRoleLabel} />}
      {role === 'DIRIGEANT' && <UnitsField units={assemblies} value={unitIds} onChange={setUnitIds} />}
      {role === 'DIRIGEANT' && manageCity && <Check checked={coordinates} onChange={setCoordinates} label={t('org.account.coordinatesCity', { city: city.name })} />}
      {askTeam && (
        <Field label={t('org.team')}>
          <Picker value={teamId} onChange={setTeamId} options={teams.map((x) => ({ id: x.id, label: x.name }))} placeholder={t('common.choose')} />
        </Field>
      )}
      <SupervisorSearch city={city} teamId={teamId || assemblies.find((a) => a.id === assemblyId)?.team?.id} value={supervisor} onChange={setSupervisor} />
      <p className="hint" style={{ margin: 0 }}>{t('org.account.handover')}</p>
    </FormModal>
  );
}

function PhoneFields({ iso, phone, onIso, onPhone }: { iso: string; phone: string; onIso: (v: string) => void; onPhone: (v: string) => void }) {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14 }}>
      <Field label={t('common.country')}><CountryDialPicker value={iso} onChange={onIso} /></Field>
      <Field label={t('org.account.phone')} hint={t('common.optional')}>
        <Input type="tel" value={phone} onChange={(e) => onPhone(e.target.value)} autoComplete="off" />
      </Field>
    </div>
  );
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

function EditAccountModal({ city, account, onClose, onSaved }: { city: OrgCity; account: OrgAccount; onClose: () => void; onSaved: (a: OrgAccount) => void }) {
  const { t } = useTranslation();
  const { manageCity } = city.capabilities;
  const [fullName, setFullName] = useState(account.fullName);
  const [username, setUsername] = useState(account.username ?? '');
  const [iso, setIso] = useState(isoOfDial(account.countryCode));
  const [phone, setPhone] = useState(account.phoneNumber ?? '');
  const [email, setEmail] = useState(account.email ?? '');
  const [title, setTitle] = useState<PastoralTitle | ''>(account.pastoralTitle ?? '');
  const [role, setRole] = useState<ModuleRole>(account.role ?? 'MEMBRE');
  const [assemblyId, setAssemblyId] = useState(account.assembly?.id ?? '');
  const [supervisor, setSupervisor] = useState<PersonChoice | null>(account.supervisor);
  const [unitIds, setUnitIds] = useState(account.units.map((u) => u.id));
  const [coordinates, setCoordinates] = useState(account.cityCoordinator);
  const { assemblies } = usePlacements(city);

  const save = useOrgMutation((body: UpdateAccountRequest) => updateAccount(city.id, account.id, body), t('org.saved'), onSaved);

  // « Dirigeant d'assemblée » vient d'une désignation (fiche de l'assemblée) : proposé seulement s'il en dirige une.
  const roles = GRANTABLE.filter((r) => r !== 'DIRIGEANT_UNITE' || account.role === r || account.leads.length > 0);
  const known = new Map<string, Ref>([...assemblies, ...account.units].map((u) => [u.id, u]));
  const options = assemblies.map(assemblyOption);
  if (account.assembly && !assemblies.some((a) => a.id === account.assembly!.id)) options.unshift({ id: account.assembly.id, label: account.assembly.name, sub: undefined });

  // Un dirigeant dont on a retiré la seule assemblée n'a plus de périmètre : corriger son téléphone reste possible, on
  // n'en redemande un que si le rôle, les assemblées suivies ou la coordination changent.
  const perimeterChanged = role !== (account.role ?? 'MEMBRE') || coordinates !== account.cityCoordinator
    || !sameSet(unitIds, account.units.map((u) => u.id));
  const perimeterMissing = role === 'DIRIGEANT' && perimeterChanged && unitIds.length === 0 && !coordinates;

  const submit = () => {
    const body: UpdateAccountRequest = {};
    if (fullName.trim() !== account.fullName) body.fullName = fullName.trim();
    if (username.trim() !== (account.username ?? '')) body.username = username.trim().toLowerCase();
    if (phone.trim() !== (account.phoneNumber ?? '') || (phone.trim() && iso !== isoOfDial(account.countryCode))) {
      body.phoneNumber = phone.trim() || null;
      body.countryCode = phone.trim() ? dialOfIso(iso) ?? account.countryCode : null;
    }
    if (email.trim() !== (account.email ?? '')) body.email = email.trim() || null;
    if (title !== (account.pastoralTitle ?? '')) body.pastoralTitle = title || null;
    if ((supervisor?.id ?? null) !== (account.supervisor?.id ?? null)) body.supervisorId = supervisor?.id ?? null;
    if (assemblyId !== (account.assembly?.id ?? '')) body.assemblyId = assemblyId || null;
    if (role !== (account.role ?? 'MEMBRE')) body.role = role as GrantableRole;
    if (role === 'DIRIGEANT') {
      if (body.role || !sameSet(unitIds, account.units.map((u) => u.id))) body.unitIds = unitIds;
      if (manageCity && (body.role || coordinates !== account.cityCoordinator)) body.coordinatesCity = coordinates;
    }
    if (Object.keys(body).length === 0) onClose();
    else save.mutate(body);
  };

  return (
    <FormModal
      title={t('org.account.edit')}
      sub={account.fullName}
      size="lg"
      onClose={onClose}
      onSubmit={submit}
      valid={!!fullName.trim() && (!account.username || !!username.trim()) && (!phone.trim() || !!iso || !!account.countryCode) && !perimeterMissing}
      pending={save.isPending}
    >
      <Field label={t('org.account.fullName')}><Input value={fullName} onChange={(e) => setFullName(e.target.value)} required /></Field>
      <Field label={t('org.credentials.username')} hint={t('org.account.usernameEditHint')}>
        <Input value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" spellCheck={false} />
      </Field>
      <PhoneFields iso={iso} phone={phone} onIso={setIso} onPhone={setPhone} />
      <Field label={t('common.email')} hint={t('common.optional')}><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      <Field label={t('org.title.label')} hint={t('org.title.hint')}><TitleSelect value={title} onChange={setTitle} /></Field>
      <Field label={t('org.account.role')} hint={roles.includes('DIRIGEANT_UNITE') ? undefined : t('org.account.leaderFromSheet')}>
        <Select value={role} onChange={(e) => setRole(e.target.value as ModuleRole)}>
          {roles.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
        </Select>
      </Field>
      {role === 'DIRIGEANT' && <UnitsField units={[...known.values()]} value={unitIds} onChange={setUnitIds} />}
      {perimeterMissing && <p className="hint" role="status" style={{ margin: 0 }}>{t(manageCity ? 'org.account.perimeterRequiredCity' : 'org.account.perimeterRequired')}</p>}
      {role === 'DIRIGEANT' && manageCity && <Check checked={coordinates} onChange={setCoordinates} label={t('org.account.coordinatesCity', { city: city.name })} />}
      <Field label={t('common.unit')}>
        <Picker
          value={assemblyId}
          onChange={setAssemblyId}
          options={manageCity || !account.assembly ? [{ id: '', label: t('common.noneOption') }, ...options] : options}
          placeholder={t('common.choose')}
        />
      </Field>
      <SupervisorSearch city={city} teamId={account.team?.id} value={supervisor} onChange={setSupervisor} />
    </FormModal>
  );
}
