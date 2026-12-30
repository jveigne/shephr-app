import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui';
import { dismissStopReport, listMembersToFollow, listStopReports, type OrgCity } from '../../services/organisationApi';
import { AssemblyStatusBadge, Empty, PersonName, QueryBody, useFmtDate, useOrgMutation } from './shared';

const h2 = { margin: '0 0 8px', fontFamily: 'var(--font-serif)', fontWeight: 500, fontSize: 18, color: 'var(--green-800)' } as const;
const muted = { color: 'var(--ink-500)', fontSize: 13 } as const;

/** Arrêts signalés, et membres d'assemblées arrêtées : personne n'est détaché, il faut les accompagner. */
export function FollowTab({ city, onOpen }: { city: OrgCity; onOpen: (id: string) => void }) {
  const { t } = useTranslation();
  const fmt = useFmtDate();
  const reportsQ = useQuery({ queryKey: ['org', 'stop-reports', city.id], queryFn: () => listStopReports(city.id) });
  const followQ = useQuery({ queryKey: ['org', 'members-to-follow', city.id], queryFn: () => listMembersToFollow(city.id) });
  const dismiss = useOrgMutation(dismissStopReport, t('org.saved'));
  return (
    <>
      {(reportsQ.isError || (reportsQ.data?.length ?? 0) > 0) && (
        <section style={{ marginBottom: 26 }}>
          <h2 style={h2}>{t('org.stop.list')}</h2>
          <QueryBody query={reportsQ}>
            {(reportsQ.data ?? []).map((r) => (
              <div key={r.id} className="card" style={{ padding: 14, marginBottom: 8, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 220 }}>
                  <strong style={{ fontWeight: 500 }}>{r.assembly.name}</strong>
                  <div style={muted}>
                    {[t('org.since', { date: fmt(r.sinceDate) }), r.reason && t(`org.reason.${r.reason}`), r.comment, r.reporterName].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <Button size="sm" variant="ghost" disabled={dismiss.isPending} onClick={() => dismiss.mutate(r.id)}>{t('org.stop.dismiss')}</Button>
                <Button size="sm" onClick={() => onOpen(r.assembly.id)}>{t('org.stop.handle')}</Button>
              </div>
            ))}
          </QueryBody>
        </section>
      )}
      <h2 style={h2}>{t('org.toFollow')}</h2>
      <QueryBody query={followQ}>
        {followQ.data?.length === 0 && <div className="card"><Empty title={t('org.noOneToFollow')} /></div>}
        {(followQ.data ?? []).map(({ assembly, members }) => (
          <section key={assembly.id} className="card" style={{ padding: 16, marginBottom: 12 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
              <strong style={{ fontWeight: 500 }}>{assembly.name}</strong>
              <AssemblyStatusBadge status={assembly.status} />
              {assembly.statusEffectiveDate && <span style={muted}>{t('org.since', { date: fmt(assembly.statusEffectiveDate) })}</span>}
              <span style={{ flex: 1 }} />
              <Button size="sm" variant="ghost" onClick={() => onOpen(assembly.id)}>{t('org.openSheetShort')}</Button>
            </div>
            <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', fontSize: 14 }}>
              {members.map((m) => (
                <div key={m.id}>
                  <PersonName person={m} />
                  <div style={muted}>{[m.phone, m.email ?? m.username].filter(Boolean).join(' · ')}</div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </QueryBody>
    </>
  );
}
