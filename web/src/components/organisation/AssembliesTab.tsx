import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Icon } from '../Icon';
import { Badge, Button, Field, Input, Select, Table, Toggle, type Column } from '../ui';
import type { PastoralTitle } from '../../services/authApi';
import {
  listAllCityAssemblies,
  listCentres,
  listQuartiers,
  listTeams,
  type AssemblyFilter,
  type AssemblyStatus,
  type OrgAssembly,
  type OrgCity,
} from '../../services/organisationApi';
import { AssemblyForm } from './AssemblyForm';
import { AssemblyStatusBadge, Empty, PersonName, QueryBody, TitleSelect, useDebounced } from './shared';

const WITHOUT = '__without__';

interface Group { key: string; title: string; sub?: string; rows: OrgAssembly[]; level: 1 | 2 }

/**
 * Vue Organisation (contrat 29_12_2026/02 §11.1) : équipes → centres → assemblées, avec « Sans centre » et
 * « Sans équipe ». Une ville sans équipe, sans centre ou sans quartier n'en montre ni colonne ni filtre.
 */
export function AssembliesTab({ city, onOpen }: { city: OrgCity; onOpen: (id: string) => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [status, setStatus] = useState<AssemblyStatus | 'ALL'>('ACTIVE');
  const [team, setTeam] = useState('');
  const [centre, setCentre] = useState('');
  const [quartier, setQuartier] = useState('');
  const [title, setTitle] = useState<PastoralTitle | ''>('');
  const [noLeader, setNoLeader] = useState(false);
  const [creating, setCreating] = useState(false);
  const q = useDebounced(text.trim());

  const teamsQ = useQuery({ queryKey: ['org', 'teams', city.id, false], queryFn: () => listTeams(city.id), enabled: city.hasTeams });
  const centresQ = useQuery({ queryKey: ['org', 'centres', city.id, false], queryFn: () => listCentres(city.id), enabled: city.hasCentres });
  const quartiersQ = useQuery({ queryKey: ['org', 'quartiers', city.id, 'ACTIVE'], queryFn: () => listQuartiers(city.id), enabled: city.hasQuartiers });

  const filter: AssemblyFilter = {
    status: status === 'ALL' ? ['ACTIVE', 'INACTIVE', 'FERMEE'] : [status],
    teamId: team && team !== WITHOUT ? team : undefined,
    withoutTeam: team === WITHOUT || undefined,
    centreId: centre && centre !== WITHOUT ? centre : undefined,
    withoutCentre: centre === WITHOUT || undefined,
    quartierId: quartier || undefined,
    withoutLeader: noLeader || undefined,
    title: title || undefined,
    q: q || undefined,
  };
  const rowsQ = useQuery({ queryKey: ['org', 'assemblies', city.id, filter], queryFn: () => listAllCityAssemblies(city.id, filter) });
  const narrowed = !!(team || centre || quartier || title || noLeader || q);

  const teams = teamsQ.data;
  const centres = centresQ.data;
  const groups = useMemo((): Group[] => {
    const rows = rowsQ.data ?? [];
    if (!city.hasTeams) return [{ key: 'all', title: '', rows, level: 1 }];
    // Les étiquettes archivées ne sont plus dans `/teams` et `/centres` : on part aussi des assemblées.
    const teamRefs = new Map<string, { name: string; sub?: string }>();
    for (const x of teams ?? []) if (!narrowed) teamRefs.set(x.id, { name: x.name, sub: x.responsible?.fullName });
    for (const x of teams ?? []) if (narrowed && rows.some((a) => a.team?.id === x.id)) teamRefs.set(x.id, { name: x.name, sub: x.responsible?.fullName });
    for (const a of rows) if (a.team && !teamRefs.has(a.team.id)) teamRefs.set(a.team.id, { name: a.team.name });
    const out: Group[] = [];
    for (const [teamId, ref] of teamRefs) {
      const inTeam = rows.filter((a) => a.team?.id === teamId);
      const centreRefs = new Map<string, { name: string; sub?: string }>();
      for (const c of centres ?? []) {
        if (c.team.id === teamId && (!narrowed || inTeam.some((a) => a.centre?.id === c.id))) {
          centreRefs.set(c.id, { name: c.name, sub: [c.responsible?.fullName, c.quartier?.name].filter(Boolean).join(' · ') });
        }
      }
      for (const a of inTeam) if (a.centre && !centreRefs.has(a.centre.id)) centreRefs.set(a.centre.id, { name: a.centre.name });
      const loose = inTeam.filter((a) => !a.centre);
      out.push({ key: teamId, title: ref.name, sub: ref.sub, rows: centreRefs.size === 0 ? loose : [], level: 1 });
      if (centreRefs.size === 0) continue;
      for (const [cid, c] of centreRefs) {
        out.push({ key: cid, title: c.name, sub: c.sub, rows: inTeam.filter((a) => a.centre?.id === cid), level: 2 });
      }
      if (loose.length > 0) out.push({ key: `${teamId}-loose`, title: t('org.withoutCentre'), rows: loose, level: 2 });
    }
    const noTeam = rows.filter((a) => !a.team);
    if (noTeam.length > 0) out.push({ key: 'no-team', title: t('org.withoutTeam'), rows: noTeam, level: 1 });
    return out;
  }, [rowsQ.data, teams, centres, city.hasTeams, narrowed, t]);

  const cols: Column<OrgAssembly>[] = [
    {
      label: t('common.unit'),
      render: (a) => (
        <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <strong style={{ fontWeight: 500, color: 'var(--ink-900)' }}>{a.name}</strong>
          {a.status !== 'ACTIVE' && <AssemblyStatusBadge status={a.status} />}
          {a.pendingStopReport && <Badge tone="earth">{t('org.stop.pending')}</Badge>}
        </span>
      ),
    },
    {
      label: t('org.principal'),
      render: (a) => (a.principal ? <PersonName person={a.principal} /> : <Badge tone="warn">{t('org.withoutLeader')}</Badge>),
    },
    { label: t('org.coLeaders'), render: (a) => a.coLeaders.map((l) => l.fullName).join(', ') || t('common.none') },
    ...(city.hasQuartiers ? [{ label: t('org.quartier'), render: (a: OrgAssembly) => a.quartier?.name ?? t('common.none') }] : []),
    {
      label: '',
      style: { width: 48 },
      render: (a) => (
        <Button variant="ghost" size="sm" aria-label={t('org.openSheet', { name: a.name })} onClick={(e) => { e.stopPropagation(); onOpen(a.id); }}>
          <Icon name="chevRight" size={14} />
        </Button>
      ),
    },
  ];

  const total = rowsQ.data?.length ?? 0;
  return (
    <>
      <div className="filters">
        <Field label={t('common.searchLabel')} style={{ minWidth: 220, flex: 1 }}>
          <Input value={text} onChange={(e) => setText(e.target.value)} icon={<Icon name="search" size={14} />} placeholder={t('org.assemblySearch')} />
        </Field>
        <Field label={t('common.status')}>
          <Select value={status} onChange={(e) => setStatus(e.target.value as AssemblyStatus | 'ALL')}>
            {(['ACTIVE', 'INACTIVE', 'FERMEE'] as const).map((s) => <option key={s} value={s}>{t(`org.status.${s}`)}</option>)}
            <option value="ALL">{t('common.allFem')}</option>
          </Select>
        </Field>
        {city.hasTeams && (
          <Field label={t('org.team')}>
            <Select value={team} onChange={(e) => { setTeam(e.target.value); setCentre(''); }}>
              <option value="">{t('common.allFem')}</option>
              {(teams ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              <option value={WITHOUT}>{t('org.withoutTeam')}</option>
            </Select>
          </Field>
        )}
        {city.hasCentres && (
          <Field label={t('org.centre')}>
            <Select value={centre} onChange={(e) => setCentre(e.target.value)}>
              <option value="">{t('common.all')}</option>
              {(centres ?? []).filter((c) => !team || c.team.id === team).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              <option value={WITHOUT}>{t('org.withoutCentre')}</option>
            </Select>
          </Field>
        )}
        {city.hasQuartiers && (
          <Field label={t('org.quartier')}>
            <Select value={quartier} onChange={(e) => setQuartier(e.target.value)}>
              <option value="">{t('common.all')}</option>
              {(quartiersQ.data ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label={t('org.title.filter')}><TitleSelect value={title} onChange={setTitle} noneLabel={t('common.all')} /></Field>
        <Field label={t('org.withoutLeader')}><Toggle checked={noLeader} onChange={setNoLeader} label={t(noLeader ? 'common.yes' : 'common.no')} /></Field>
        {city.capabilities.createAssembly && (
          <div className="right">
            <Button variant="primary" iconL={<Icon name="plus" size={14} />} onClick={() => setCreating(true)}>{t('units.newUnit')}</Button>
          </div>
        )}
      </div>

      <QueryBody query={rowsQ}>
        <div style={{ color: 'var(--ink-500)', fontSize: 13, margin: '14px 0 10px' }}>{t('units.count', { count: total })}</div>
        {total === 0 && (narrowed || groups.length <= 1) ? (
          <div className="card"><Empty title={t('units.noUnit')} text={narrowed || status !== 'ACTIVE' ? t('ui.adjustFilters') : undefined} /></div>
        ) : (
          groups.map((g) => (
            <section key={g.key} style={{ marginBottom: g.level === 1 && g.rows.length === 0 ? 8 : 18, marginLeft: g.level === 2 ? 14 : 0 }}>
              {g.title && (
                <h2 style={{ margin: '0 0 8px', fontFamily: 'var(--font-serif)', fontWeight: 500, fontSize: g.level === 1 ? 20 : 16, color: 'var(--green-800)' }}>
                  {g.title}
                  {g.sub && <span style={{ fontFamily: 'var(--font-sans)', fontSize: 13, color: 'var(--ink-500)' }}> · {g.sub}</span>}
                </h2>
              )}
              {g.rows.length > 0 ? (
                <div className="card" style={{ padding: 0 }}><Table columns={cols} rows={g.rows} onRowClick={(a) => onOpen(a.id)} zebra /></div>
              ) : (
                g.level === 2 && <p className="hint" style={{ margin: 0 }}>{t('units.noUnit')}</p>
              )}
            </section>
          ))
        )}
      </QueryBody>

      {creating && <AssemblyForm city={city} onClose={() => setCreating(false)} onSaved={(a) => { setCreating(false); onOpen(a.id); }} />}
    </>
  );
}
