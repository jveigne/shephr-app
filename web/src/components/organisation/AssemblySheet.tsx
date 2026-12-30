import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Icon } from '../Icon';
import { Badge, Button, Checkbox, Drawer, Field, IconButton, Input, Select } from '../ui';
import { useToast } from '../Toast';
import {
  CO_LEADER_MAX,
  addCoLeader,
  changeAssemblyStatus,
  getAssembly,
  listAssemblyLeaders,
  listAssemblyMembers,
  listStatusHistory,
  removeCoLeader,
  reportStop,
  setPrincipal,
  updateCoLeader,
  type AssemblyStatus,
  type CoLeaderRole,
  type OrgAssembly,
  type OrgCity,
  type OrgLeader,
  type StatusReason,
} from '../../services/organisationApi';
import { AppointMemberDialog } from './AppointMemberDialog';
import { AssemblyForm } from './AssemblyForm';
import {
  AssemblyStatusBadge,
  CoRoleFields,
  DesignationSearch,
  FormModal,
  PersonName,
  QueryBody,
  ReasonSelect,
  coRoleValid,
  today,
  useCoRoleLabel,
  useFmtDate,
  useOrgMutation,
  type PersonChoice,
} from './shared';

type Dialog =
  | { kind: 'edit' | 'principal' | 'removePrincipal' | 'status' | 'stop' }
  | { kind: 'coLeader'; leader?: OrgLeader }
  | { kind: 'appointMember' }
  | { kind: 'removeCoLeader'; leader: OrgLeader };

const muted = { color: 'var(--ink-500)', fontSize: 13 } as const;

/** Fiche d'une assemblée — contrat 29_12_2026/02 §11.1. Chaque bouton suit `actions`, calculé par le serveur. */
export function AssemblySheet({ id, city, onClose }: { id: string; city: OrgCity; onClose: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmtDate();
  const coRole = useCoRoleLabel();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [history, setHistory] = useState(false);

  const sheetQ = useQuery({ queryKey: ['org', 'assembly', id], queryFn: () => getAssembly(id), retry: false });
  const a = sheetQ.data;
  const leadersQ = useQuery({
    queryKey: ['org', 'assembly', id, 'leaders', history],
    queryFn: () => listAssemblyLeaders(id, history),
    enabled: !!a,
  });
  const statusQ = useQuery({ queryKey: ['org', 'assembly', id, 'status'], queryFn: () => listStatusHistory(id), enabled: !!a });
  const membersQ = useQuery({
    queryKey: ['org', 'assembly', id, 'members'],
    queryFn: () => listAssemblyMembers(id),
    enabled: !!a?.actions.viewMembers,
  });
  const active = (leadersQ.data ?? []).filter((l) => l.active);
  const principalRow = active.find((l) => l.kind === 'PRINCIPAL');
  const others = (l?: OrgLeader) => (l && l.otherAssemblyCount > 0 ? <span style={muted}> · {t('org.otherAssemblies', { count: l.otherAssemblyCount })}</span> : null);
  const close = () => setDialog(null);

  return (
    <>
      <Drawer
        open
        onClose={() => {
          if (!dialog) onClose();
        }}
        title={a?.name ?? t('common.unit')}
        sub={a?.cityName}
        footer={
          a && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {a.actions.reportStop && <Button onClick={() => setDialog({ kind: 'stop' })}>{t('org.stop.action')}</Button>}
              {a.actions.changeStatus && <Button onClick={() => setDialog({ kind: 'status' })}>{t('org.changeStatus')}</Button>}
              {a.actions.reopen && <Button onClick={() => setDialog({ kind: 'status' })}>{t('org.reopen')}</Button>}
              {(a.actions.edit || a.actions.changeTeam) && (
                <Button variant="primary" iconL={<Icon name="edit" size={14} />} onClick={() => setDialog({ kind: 'edit' })}>{t('common.edit')}</Button>
              )}
            </div>
          )
        }
      >
        <QueryBody query={sheetQ}>
          {a && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <AssemblyStatusBadge status={a.status} />
                {a.statusEffectiveDate && <span style={muted}>{t('org.since', { date: fmt(a.statusEffectiveDate) })}</span>}
                {a.withoutLeader && <Badge tone="warn">{t('org.withoutLeader')}</Badge>}
                {a.pendingStopReport && <Badge tone="earth">{t('org.stop.pending')}</Badge>}
              </div>

              <dl style={{ margin: 0, display: 'grid', gap: 8, gridTemplateColumns: 'auto 1fr', columnGap: 16, fontSize: 14 }}>
                {([
                  [t('org.team'), a.team?.name],
                  [t('org.centre'), a.centre?.name],
                  [t('org.quartier'), a.quartier?.name],
                  [t('units.languageLabel'), t(`units.languages.${a.language}`)],
                  [t('org.openedOn'), a.openedOn ? fmt(a.openedOn) : null],
                ] as [string, string | null | undefined][])
                  .filter(([, v]) => v)
                  .map(([k, v]) => (
                    <div key={k} style={{ display: 'contents' }}>
                      <dt style={{ color: 'var(--ink-500)' }}>{k}</dt>
                      <dd style={{ margin: 0 }}>{v}</dd>
                    </div>
                  ))}
              </dl>

              <Section title={t('org.leaders')}>
                <Row
                  main={a.principal ? <><PersonName person={a.principal} />{others(principalRow)}</> : <span style={muted}>{t('org.withoutLeader')}</span>}
                  sub={t('org.principal')}
                  actions={a.actions.manageLeaders && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'principal' })}>{t(a.principal ? 'org.change' : 'org.appoint')}</Button>
                      {a.principal && <IconButton icon={<Icon name="x" size={14} />} title={t('org.remove')} aria-label={t('org.remove')} onClick={() => setDialog({ kind: 'removePrincipal' })} />}
                    </>
                  )}
                />
                {a.coLeaders.map((l, i) => (
                  <Row
                    key={l.id}
                    main={<><PersonName person={l} />{others(l)}</>}
                    sub={[t('org.nthLeader', { n: i + 2 }), coRole(l)].filter(Boolean).join(' · ')}
                    actions={a.actions.manageLeaders && (
                      <>
                        <IconButton icon={<Icon name="edit" size={14} />} title={t('common.edit')} aria-label={t('common.edit')} onClick={() => setDialog({ kind: 'coLeader', leader: l })} />
                        <IconButton icon={<Icon name="x" size={14} />} title={t('org.remove')} aria-label={t('org.remove')} onClick={() => setDialog({ kind: 'removeCoLeader', leader: l })} />
                      </>
                    )}
                  />
                ))}
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {a.actions.manageLeaders && a.coLeaders.length < CO_LEADER_MAX && (
                    <Button size="sm" iconL={<Icon name="plus" size={13} />} onClick={() => setDialog({ kind: 'coLeader' })}>{t('org.addCoLeader')}</Button>
                  )}
                  {a.actions.appointMembers && !a.actions.manageLeaders && (
                    <Button size="sm" iconL={<Icon name="plus" size={13} />} onClick={() => setDialog({ kind: 'appointMember' })}>{t('org.appointMember')}</Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => setHistory((v) => !v)}>{t(history ? 'org.hideHistory' : 'org.leaderHistory')}</Button>
                </div>
                {history && leadersQ.isError && <span className="err">{t('org.loadFailed')}</span>}
                {history && (leadersQ.data ?? []).filter((l) => !l.active).map((l) => (
                  <Row
                    key={l.id}
                    main={<PersonName person={l} />}
                    sub={[t(l.kind === 'PRINCIPAL' ? 'org.principal' : 'org.coLeader'), coRole(l), t('org.period', { from: fmt(l.startedOn), to: fmt(l.endedOn) })].filter(Boolean).join(' · ')}
                  />
                ))}
                {history && leadersQ.isSuccess && leadersQ.data.every((l) => l.active) && <span style={muted}>{t('org.noHistory')}</span>}
              </Section>

              <Section title={t('org.statusHistory')}>
                {statusQ.isLoading && <span style={muted}>{t('common.loading')}</span>}
                {statusQ.isError && <span className="err">{t('org.loadFailed')}</span>}
                {statusQ.data?.length === 0 && <span style={muted}>{t('org.noHistory')}</span>}
                {(statusQ.data ?? []).map((h) => (
                  <Row
                    key={h.id}
                    main={<><AssemblyStatusBadge status={h.newStatus} /> <span style={{ fontSize: 14 }}>{fmt(h.effectiveDate)}</span></>}
                    sub={[h.reason && t(`org.reason.${h.reason}`), h.comment, h.prayer && t('org.prayer'), h.authorName].filter(Boolean).join(' · ')}
                  />
                ))}
              </Section>

              {a.actions.viewMembers && (
                <Section title={t('org.members')}>
                  {membersQ.isLoading && <span style={muted}>{t('common.loading')}</span>}
                  {membersQ.isError && <span className="err">{t('org.loadFailed')}</span>}
                  {membersQ.data?.length === 0 && <span style={muted}>{t('org.noMember')}</span>}
                  {(membersQ.data ?? []).map((m) => (
                    <Row
                      key={m.id}
                      main={<PersonName person={m} />}
                      sub={[m.isLeader && t('org.isLeader'), m.phone, m.email ?? m.username, !m.active && t('common.inactive')].filter(Boolean).join(' · ')}
                    />
                  ))}
                </Section>
              )}
            </div>
          )}
        </QueryBody>
      </Drawer>

      {a && dialog?.kind === 'edit' && <AssemblyForm city={city} assembly={a} onClose={close} onSaved={close} />}
      {a && dialog?.kind === 'appointMember' && <AppointMemberDialog assembly={a} onClose={close} />}
      {a && dialog?.kind === 'principal' && <PrincipalDialog city={city} assembly={a} onClose={close} />}
      {a && dialog?.kind === 'removePrincipal' && <RemoveLeaderDialog assembly={a} name={a.principal?.fullName ?? ''} onClose={close} />}
      {a && dialog?.kind === 'removeCoLeader' && <RemoveLeaderDialog assembly={a} leader={dialog.leader} name={dialog.leader.fullName} onClose={close} />}
      {a && dialog?.kind === 'coLeader' && <CoLeaderDialog city={city} assembly={a} leader={dialog.leader} onClose={close} />}
      {a && dialog?.kind === 'status' && <StatusDialog assembly={a} onClose={close} />}
      {a && dialog?.kind === 'stop' && <StopDialog assembly={a} onClose={close} />}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <h3 style={{ margin: 0, fontFamily: 'var(--font-serif)', fontWeight: 500, fontSize: 16, color: 'var(--green-800)' }}>{title}</h3>
      {children}
    </section>
  );
}

function Row({ main, sub, actions }: { main: ReactNode; sub?: string; actions?: ReactNode }) {
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      <div style={{ flex: 1, minWidth: 0, fontSize: 14, overflowWrap: 'anywhere' }}>
        <div>{main}</div>
        {sub && <div style={muted}>{sub}</div>}
      </div>
      {actions && <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>{actions}</div>}
    </div>
  );
}

function PrincipalDialog({ city, assembly, onClose }: { city: OrgCity; assembly: OrgAssembly; onClose: () => void }) {
  const { t } = useTranslation();
  const [person, setPerson] = useState<PersonChoice | null>(null);
  const [startedOn, setStartedOn] = useState(today());
  const [keep, setKeep] = useState(false);
  const save = useOrgMutation(
    () => setPrincipal(assembly.id, { userId: person!.id, startedOn, previousBecomesCoLeader: assembly.principal ? keep : undefined }),
    t('org.saved'),
    onClose,
  );
  return (
    <FormModal title={t('org.principal')} sub={assembly.name} onClose={onClose} onSubmit={() => save.mutate(undefined)} valid={!!person && !!startedOn} pending={save.isPending}>
      <Field label={t('org.person')}><DesignationSearch city={city} value={person} onChange={setPerson} /></Field>
      <Field label={t('org.startedOn')}><Input type="date" value={startedOn} max={today()} onChange={(e) => setStartedOn(e.target.value)} required /></Field>
      {assembly.principal && <Check checked={keep} onChange={setKeep} label={t('org.previousBecomesCoLeader', { name: assembly.principal.fullName })} />}
    </FormModal>
  );
}

function RemoveLeaderDialog({ assembly, leader, name, onClose }: { assembly: OrgAssembly; leader?: OrgLeader; name: string; onClose: () => void }) {
  const { t } = useTranslation();
  const save = useOrgMutation(
    () => (leader ? removeCoLeader(assembly.id, leader.id) : setPrincipal(assembly.id, { userId: null })),
    t('org.saved'),
    onClose,
  );
  return (
    <FormModal title={t('org.removeTitle')} sub={assembly.name} onClose={onClose} onSubmit={() => save.mutate(undefined)} pending={save.isPending} danger submitLabel={t('org.remove')}>
      <p style={{ margin: 0 }}>{t(leader ? 'org.removeCoLeaderText' : 'org.removePrincipalText', { name })}</p>
    </FormModal>
  );
}

function CoLeaderDialog({ city, assembly, leader, onClose }: { city: OrgCity; assembly: OrgAssembly; leader?: OrgLeader; onClose: () => void }) {
  const { t } = useTranslation();
  const [person, setPerson] = useState<PersonChoice | null>(null);
  const [role, setRole] = useState<CoLeaderRole | ''>(leader?.coRole ?? '');
  const [label, setLabel] = useState(leader?.coRoleLabel ?? '');
  const [startedOn, setStartedOn] = useState(today());
  const save = useOrgMutation(
    () => {
      const coRole = role as CoLeaderRole;
      const coRoleLabel = role === 'AUTRE' ? label.trim() : undefined;
      return leader
        ? updateCoLeader(assembly.id, leader.id, { coRole, coRoleLabel })
        : addCoLeader(assembly.id, { userId: person!.id, coRole, coRoleLabel, startedOn });
    },
    t('org.saved'),
    onClose,
  );
  return (
    <FormModal title={t('org.coLeader')} sub={leader?.fullName ?? assembly.name} onClose={onClose} onSubmit={() => save.mutate(undefined)} valid={(!!leader || !!person) && coRoleValid(role, label)} pending={save.isPending}>
      {!leader && <Field label={t('org.person')}><DesignationSearch city={city} value={person} onChange={setPerson} /></Field>}
      <CoRoleFields role={role} label={label} onRole={setRole} onLabel={setLabel} />
      {!leader && <Field label={t('org.startedOn')}><Input type="date" value={startedOn} max={today()} onChange={(e) => setStartedOn(e.target.value)} required /></Field>}
    </FormModal>
  );
}

const TRANSITIONS: Record<AssemblyStatus, AssemblyStatus[]> = {
  ACTIVE: ['INACTIVE', 'FERMEE'],
  INACTIVE: ['ACTIVE', 'FERMEE'],
  FERMEE: ['ACTIVE'],
};

function StatusDialog({ assembly, onClose }: { assembly: OrgAssembly; onClose: () => void }) {
  const { t } = useTranslation();
  const { push } = useToast();
  const [status, setStatus] = useState<AssemblyStatus>(TRANSITIONS[assembly.status][0]);
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState<StatusReason | ''>('');
  const [comment, setComment] = useState('');
  const [prayer, setPrayer] = useState(false);
  const stopping = status !== 'ACTIVE';
  const save = useOrgMutation(
    () =>
      changeAssemblyStatus(assembly.id, {
        status,
        effectiveDate: date,
        reason: stopping && reason ? reason : undefined,
        comment: comment.trim() || undefined,
        prayer: stopping && prayer,
      }),
    t('org.saved'),
    (r) => {
      // Des réunions sont déjà saisies après la date choisie : elles restent, on le signale seulement.
      if (r.meetingsAfterEffectiveDate > 0) {
        push({ kind: 'ok', title: t('org.meetingsAfter'), msg: t('org.meetingsAfterText', { count: r.meetingsAfterEffectiveDate }) });
      }
      onClose();
    },
  );
  const valid = !!date && (status !== 'FERMEE' || (!!reason && (reason !== 'AUTRE' || comment.trim().length > 0)));
  return (
    <FormModal title={t(assembly.status === 'FERMEE' ? 'org.reopen' : 'org.changeStatus')} sub={assembly.name} onClose={onClose} onSubmit={() => save.mutate(undefined)} valid={valid} pending={save.isPending}>
      <Field label={t('org.newStatus')}>
        <Select value={status} onChange={(e) => setStatus(e.target.value as AssemblyStatus)}>
          {TRANSITIONS[assembly.status].map((s) => <option key={s} value={s}>{t(`org.status.${s}`)}</option>)}
        </Select>
      </Field>
      <Field label={t('org.effectiveDate')}><Input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} required /></Field>
      {stopping && (
        <Field label={t('org.reasonLabel')} hint={status === 'FERMEE' ? undefined : t('common.optional')}>
          <ReasonSelect value={reason} onChange={setReason} />
        </Field>
      )}
      <Field label={t('org.comment')} hint={status === 'FERMEE' && reason === 'AUTRE' ? t('org.commentRequired') : t('common.optional')}>
        <textarea className="textarea" rows={3} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} />
      </Field>
      {stopping && <Check checked={prayer} onChange={setPrayer} label={t('org.prayer')} />}
      {stopping && <p className="hint" style={{ margin: 0 }}>{t('org.membersKept')}</p>}
    </FormModal>
  );
}

function StopDialog({ assembly, onClose }: { assembly: OrgAssembly; onClose: () => void }) {
  const { t } = useTranslation();
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState<StatusReason | ''>('');
  const [comment, setComment] = useState('');
  const save = useOrgMutation(
    () => reportStop(assembly.id, { sinceDate: date, reason: reason || undefined, comment: comment.trim() || undefined }),
    t('org.stop.sent'),
    onClose,
  );
  return (
    <FormModal title={t('org.stop.action')} sub={assembly.name} onClose={onClose} onSubmit={() => save.mutate(undefined)} valid={!!date} pending={save.isPending} submitLabel={t('org.stop.send')}>
      <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-600)' }}>{t('org.stop.text')}</p>
      <Field label={t('org.stop.since')}><Input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} required /></Field>
      <Field label={t('org.reasonLabel')} hint={t('common.optional')}><ReasonSelect value={reason} onChange={setReason} /></Field>
      <Field label={t('org.comment')} hint={t('common.optional')}>
        <textarea className="textarea" rows={3} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} />
      </Field>
    </FormModal>
  );
}

export function Check({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 14, cursor: 'pointer' }}>
      <Checkbox checked={checked} onChange={onChange} />
      {label}
    </label>
  );
}
