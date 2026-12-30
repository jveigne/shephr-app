import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Icon } from '../Icon';
import { Badge, Button, Field, Input, Modal, Select } from '../ui';
import { useToast } from '../Toast';
import { listUsers } from '../../services/adminApi';
import type { PastoralTitle } from '../../services/authApi';
import {
  CO_LEADER_ROLES,
  PASTORAL_TITLES,
  STATUS_REASONS,
  listAccounts,
  type AssemblyStatus,
  type CoLeaderRole,
  type OrgCity,
  type OrgLeader,
  type StatusReason,
} from '../../services/organisationApi';

// Briques partagées de l'écran Organisation (JP 29/12, contrat 29_12_2026/02 §11.1 n°3 et n°4).

export const errMsg = (err: unknown, fallback: string) =>
  (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

/** Date locale du jour, « yyyy-MM-dd ». */
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function useFmtDate() {
  const { i18n } = useTranslation();
  const locale = i18n.language.startsWith('en') ? 'en-GB' : 'fr-FR';
  return (iso: string | null | undefined) => {
    if (!iso) return '—';
    // Un LocalDate se lit en heure locale : `new Date('2026-12-29')` serait minuit UTC, donc la veille à l'ouest.
    const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
  };
}

export function useDebounced(value: string, delayMs = 300): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export const administersCity = (c: OrgCity) => c.capabilities.manageCity || c.capabilities.manageTeamIds.length > 0;

/** Écriture : relit ce qui dépend de l'organisation, puis dit le résultat (phrase du serveur en cas de refus). */
export function useOrgMutation<V, R>(fn: (v: V) => Promise<R>, okTitle: string, onDone?: (r: R) => void) {
  const { t } = useTranslation();
  const { push } = useToast();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      for (const key of [['org'], ['admin', 'units'], ['assembly']]) void qc.invalidateQueries({ queryKey: key });
      push({ kind: 'ok', title: okTitle });
      onDone?.(r);
    },
    onError: (err) => push({ kind: 'error', title: t('org.refused'), msg: errMsg(err, t('common.retryLater')) }),
  });
}

/** États communs d'une lecture : chargement, refus ou panne (avec « Réessayer »), sinon le contenu. */
export function QueryBody({
  query,
  children,
}: {
  query: { isLoading: boolean; isError: boolean; error: unknown; refetch: () => unknown };
  children: ReactNode;
}) {
  const { t } = useTranslation();
  if (query.isLoading) return <p className="section-sub">{t('common.loading')}</p>;
  if (query.isError) {
    const refused = (query.error as { response?: { status?: number } })?.response?.status === 403;
    return (
      <div className="empty" role="alert">
        <div className="icon-wrap"><Icon name={refused ? 'lock' : 'warning'} size={26} /></div>
        <h4>{t(refused ? 'org.accessRefused' : 'org.loadFailed')}</h4>
        <p>{errMsg(query.error, t('common.retryLater'))}</p>
        {!refused && <Button onClick={() => query.refetch()}>{t('org.retry')}</Button>}
      </div>
    );
  }
  return <>{children}</>;
}

export function Empty({ title, text, action }: { title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="icon-wrap"><Icon name="inbox" size={26} /></div>
      <h4>{title}</h4>
      {text && <p>{text}</p>}
      {action}
    </div>
  );
}

const STATUS_TONE = { ACTIVE: 'ok', INACTIVE: 'warn', FERMEE: 'gray' } as const;

export function AssemblyStatusBadge({ status }: { status: AssemblyStatus }) {
  const { t } = useTranslation();
  return <Badge tone={STATUS_TONE[status]} dot>{t(`org.status.${status}`)}</Badge>;
}

export function PersonName({ person }: { person: { fullName: string; pastoralTitle: PastoralTitle | null } }) {
  const { t } = useTranslation();
  return (
    <span>
      {person.fullName}
      {person.pastoralTitle && <span style={{ color: 'var(--ink-500)' }}> · {t(`org.title.${person.pastoralTitle}`)}</span>}
    </span>
  );
}

export function useCoRoleLabel() {
  const { t } = useTranslation();
  return (l: Pick<OrgLeader, 'coRole' | 'coRoleLabel'>) =>
    l.coRole === 'AUTRE' && l.coRoleLabel ? l.coRoleLabel : l.coRole ? t(`org.coRole.${l.coRole}`) : '';
}

// ---- listes à choix unique

export function TitleSelect({ value, onChange, noneLabel }: { value: string; onChange: (v: PastoralTitle | '') => void; noneLabel?: string }) {
  const { t } = useTranslation();
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value as PastoralTitle | '')}>
      <option value="">{noneLabel ?? t('org.title.none')}</option>
      {PASTORAL_TITLES.map((x) => <option key={x} value={x}>{t(`org.title.${x}`)}</option>)}
    </Select>
  );
}

export function ReasonSelect({ value, onChange }: { value: string; onChange: (v: StatusReason | '') => void }) {
  const { t } = useTranslation();
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value as StatusReason | '')}>
      <option value="">{t('common.choose')}</option>
      {STATUS_REASONS.map((x) => <option key={x} value={x}>{t(`org.reason.${x}`)}</option>)}
    </Select>
  );
}

/** Rôle d'un co-dirigeant ; « Autre » demande un libellé (`CO_ROLE_LABEL_REQUIRED`). */
export function CoRoleFields({
  role,
  label,
  onRole,
  onLabel,
}: {
  role: CoLeaderRole | '';
  label: string;
  onRole: (r: CoLeaderRole | '') => void;
  onLabel: (l: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Field label={t('org.coRole.label')}>
        <Select value={role} onChange={(e) => onRole(e.target.value as CoLeaderRole | '')}>
          <option value="">{t('common.choose')}</option>
          {CO_LEADER_ROLES.map((x) => <option key={x} value={x}>{t(`org.coRole.${x}`)}</option>)}
        </Select>
      </Field>
      {role === 'AUTRE' && (
        <Field label={t('org.coRole.otherLabel')}>
          <Input value={label} maxLength={80} onChange={(e) => onLabel(e.target.value)} />
        </Field>
      )}
    </>
  );
}

export const coRoleValid = (role: CoLeaderRole | '', label: string) => role !== '' && (role !== 'AUTRE' || label.trim().length > 0);

// ---- recherche d'une personne

export interface PersonChoice { id: string; fullName: string; sub?: string }

export function PersonSearch({
  value,
  onChange,
  search,
  cacheKey,
}: {
  value: PersonChoice | null;
  onChange: (p: PersonChoice | null) => void;
  search: (q: string) => Promise<PersonChoice[]>;
  cacheKey: unknown[];
}) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const q = useDebounced(text.trim());
  const resultsQ = useQuery({
    queryKey: ['org', 'person-search', ...cacheKey, q],
    queryFn: () => search(q),
    enabled: value == null && q.length >= 2,
    retry: false,
  });

  if (value) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Badge tone="green">{value.fullName}</Badge>
        <Button variant="ghost" size="sm" onClick={() => { setText(''); onChange(null); }}>{t('org.change')}</Button>
      </div>
    );
  }
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <Input
        value={text}
        onChange={(e) => setText(e.target.value)}
        icon={<Icon name="search" size={14} />}
        placeholder={t('org.personSearch')}
      />
      {resultsQ.isFetching && <span className="hint">{t('common.loading')}</span>}
      {resultsQ.isError && <span className="err">{errMsg(resultsQ.error, t('org.loadFailed'))}</span>}
      {!resultsQ.isFetching && resultsQ.data?.length === 0 && <span className="hint">{t('org.personNone')}</span>}
      {(resultsQ.data ?? []).map((p) => (
        <button key={p.id} type="button" className="picker-opt" style={{ border: '1px solid var(--line)', borderRadius: 8 }} onClick={() => onChange(p)}>
          <span className="picker-opt-label">{p.fullName}</span>
          {p.sub && <span className="picker-opt-sub">{p.sub}</span>}
        </button>
      ))}
    </div>
  );
}

/**
 * Qui peut être désigné (dirigeant, responsable, administrateur d'équipe) : un administrateur cherche parmi
 * les comptes de sa ville ou de son équipe ; les autres (coordinateur, chaîne) dans l'annuaire que leur rôle
 * leur montre déjà. Le serveur refuse toute personne hors du périmètre.
 */
export function DesignationSearch({ city, value, onChange }: { city: OrgCity; value: PersonChoice | null; onChange: (p: PersonChoice | null) => void }) {
  const admin = administersCity(city);
  return (
    <PersonSearch
      value={value}
      onChange={onChange}
      cacheKey={[city.id, admin]}
      search={async (q) => {
        if (admin) {
          const res = await listAccounts(city.id, { q, active: true, size: 10 });
          return res.content.map((a) => ({
            id: a.id,
            fullName: a.fullName,
            sub: [a.username ?? a.email, a.assembly?.name].filter(Boolean).join(' · '),
          }));
        }
        const res = await listUsers({ search: q, active: true, size: 10 });
        return res.content.map((u) => ({ id: u.id, fullName: u.fullName, sub: u.username ?? u.email ?? undefined }));
      }}
    />
  );
}

// ---- modales

export function FormModal({
  title,
  sub,
  onClose,
  onSubmit,
  valid = true,
  pending,
  submitLabel,
  danger,
  size,
  children,
}: {
  title: string;
  sub?: ReactNode;
  onClose: () => void;
  onSubmit: () => void;
  valid?: boolean;
  pending: boolean;
  submitLabel?: string;
  danger?: boolean;
  size?: 'lg';
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      sub={sub}
      size={size}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant={danger ? 'danger' : 'primary'} type="submit" form="org-form" disabled={!valid || pending}>
            {pending ? t('common.saving') : submitLabel ?? t('common.save')}
          </Button>
        </>
      }
    >
      <form
        id="org-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !pending) onSubmit();
        }}
        style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
      >
        {children}
      </form>
    </Modal>
  );
}
