import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon } from '../components/Icon';
import {
  Badge,
  Button,
  Field,
  IconButton,
  Input,
  Modal,
  Pagination,
  Picker,
  Select,
  Table,
  Toggle,
  TopBar,
  type Column,
} from '../components/ui';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { canCreateAssembly, canManageUnits, isSecretariat, type Language } from '../services/authApi';
import {
  createUnit,
  deleteUnit,
  listAssemblyHistory,
  listCountries,
  listLocalities,
  listUnits,
  listUsers,
  listZones,
  updateUnit,
  type AssemblyCreationRow,
  type CountryResponse,
  type LocalityResponse,
  type UnitResponse,
  type ZoneResponse,
} from '../services/adminApi';
import { contactMailto, contactWhatsapp, useContactSettings } from '../services/contactApi';
import { ConfirmDelete } from './Zones';
import { getAssembly, type AssemblyStatus } from '../services/organisationApi';
import { countryDisplayName, countryOptions as toCountryOptions } from '../utils/countries';
import { AssemblyStatusBadge } from '../components/organisation/shared';

/** JP 29/12 (contrat 29_12_2026/02 §8) : un serveur antérieur n'envoie que `active`. */
const statusOf = (u: UnitResponse): AssemblyStatus => u.status ?? (u.active ? 'ACTIVE' : 'INACTIVE');

const errMsg = (err: unknown, fallback: string) =>
  (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

/** Code métier d'une 422 (`ApiError.error`). */
const errCode = (err: unknown): string | null =>
  (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? null;

/** D-ETU-24 (JP 21/10) : langues possibles d'une assemblée (enum `auth.Language`). */
const UNIT_LANGUAGES: Language[] = ['FR', 'EN'];

export function UnitesPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const { me } = useAuth();
  const ministryId = me?.ministryId ?? null;
  // Deux droits distincts sur cet écran, à ne pas confondre (RG-BQ-12) :
  //  - ADMINISTRER (modifier / supprimer) reste gardé par `requireCanManageInLocality` côté
  //    serveur → `canManageUnits`, inchangé. Afficher ces actions plus largement ne produirait
  //    que des 403 ;
  //  - CRÉER est ouvert à tout membre du ministère → `canCreate` plus bas.
  const canAdminister = canManageUnits(me);
  // Palier C4 (JP 14/08) : l'onglet Historique n'est proposé qu'au SECRETARIAT et au SUPER_ADMIN,
  // miroir de la garde serveur de GET /units/history (tout autre rôle → 403).
  const canSeeHistory = isSecretariat(me) || !!me?.superAdmin;

  const [tab, setTab] = useState<'units' | 'history'>('units');
  const activeTab = canSeeHistory ? tab : 'units';
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<AssemblyStatus | ''>('');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<UnitResponse | null>(null);
  const [toDelete, setToDelete] = useState<UnitResponse | null>(null);

  const localitiesQ = useQuery({ queryKey: ['admin', 'localities'], queryFn: () => listLocalities() });
  const unitsQ = useQuery({ queryKey: ['admin', 'units'], queryFn: () => listUnits() });
  // Référentiel de la cascade Pays → Région → Ville du formulaire (mêmes clés de cache que les
  // autres pages Structure). Lecture ouverte à tout membre du ministère depuis RG-BQ-12.
  const countriesQ = useQuery({ queryKey: ['admin', 'countries'], queryFn: listCountries });
  const zonesQ = useQuery({ queryKey: ['admin', 'zones'], queryFn: () => listZones() });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['admin', 'units'] });

  const createM = useMutation({
    mutationFn: createUnit,
    onSuccess: () => { invalidate(); setCreating(false); push({ kind: 'ok', title: t('units.created') }); },
    onError: (err) => {
      // STRUCTURE_NAME_EXISTS (RG-DS-03 étendue à la création directe) : le message serveur dit
      // déjà quoi faire (« … existe déjà dans <ville> »), on l'affiche tel quel sous un titre
      // qui ne le contredit pas.
      const code = errCode(err);
      push({
        kind: 'error',
        title: code === 'STRUCTURE_NAME_EXISTS' ? t('units.nameExists') : t('units.createRefused'),
        msg: errMsg(err, t('units.createFailed')),
      });
    },
  });
  const updateM = useMutation({
    mutationFn: ({ id, ...payload }: { id: string; name?: string; localityId?: string; active?: boolean; language?: Language }) =>
      updateUnit(id, payload),
    onSuccess: () => { invalidate(); setEditing(null); push({ kind: 'ok', title: t('units.updated') }); },
    onError: (err) => push({ kind: 'error', title: t('units.updateRefused'), msg: errMsg(err, t('units.updateFailed')) }),
  });
  const deleteM = useMutation({
    mutationFn: (id: string) => deleteUnit(id),
    onSuccess: () => { invalidate(); setToDelete(null); push({ kind: 'ok', title: t('units.deleted') }); },
    onError: (err) => push({ kind: 'error', title: t('units.deleteRefused'), msg: errMsg(err, t('units.deleteFailed')) }),
  });

  const rows = useMemo(() => {
    const all = (unitsQ.data ?? []).filter((u) => !status || statusOf(u) === status);
    if (!search) return all;
    const q = search.toLowerCase();
    return all.filter((u) => `${u.name} ${u.localityName} ${u.joinCode}`.toLowerCase().includes(q));
  }, [unitsQ.data, search, status]);

  const localities = localitiesQ.data ?? [];
  // RG-BQ-12 (JP 16/08) : la création d'une assemblée n'a PLUS aucune contrainte de rôle ni de
  // géographie — tout compte du ministère en crée une dans la ville de son choix. Le droit passe
  // par `canCreateAssembly` (même prédicat que l'offre de création des Réglages) ; reste le
  // prérequis technique d'avoir au moins une ville où la poser.
  const canCreate = canCreateAssembly(me) && localities.length > 0;

  const cols: Column<UnitResponse>[] = [
    { label: t('units.colUnit'), render: (u) => <span style={{ fontWeight: 500, color: 'var(--ink-900)' }}>{u.name}</span> },
    { label: t('common.locality'), render: (u) => u.localityName },
    // D-ETU-24 (JP 21/10) : langue de l'assemblée — un backend antérieur ne la renvoie pas (FR).
    { label: t('units.colLanguage'), render: (u) => <Badge tone="gray">{u.language ?? 'FR'}</Badge> },
    {
      label: t('units.colCode'),
      render: (u) => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--ink-600)' }}>{u.joinCode}</span>,
    },
    { label: t('common.status'), render: (u) => <AssemblyStatusBadge status={statusOf(u)} /> },
    ...(canAdminister
      ? [{
          label: '',
          style: { width: 90 },
          render: (u: UnitResponse) => (
            <div className="row-actions">
              <IconButton icon={<Icon name="edit" size={15} />} title={t('common.edit')} onClick={() => setEditing(u)} />
              {/* JP 29/12 : supprimer est réservé au superAdmin ; les autres ferment l'assemblée. */}
              {me?.superAdmin && (
                <IconButton icon={<Icon name="trash" size={15} />} danger title={t('common.delete')} onClick={() => setToDelete(u)} />
              )}
            </div>
          ),
        } as Column<UnitResponse>]
      : []),
  ];

  return (
    <>
      <TopBar
        title={t('units.title')}
        crumbs={[t('common.brand'), t('nav.structure'), t('units.title')]}
        actions={
          // RG-BQ-12 : plus de repli « Demander une assemblée » — la création directe est ouverte
          // à tous, la demande n'a plus d'objet pour ce niveau (ville/région/nation restent fermées).
          canCreate ? (
            <Button
              variant="primary"
              iconL={<Icon name="plus" size={15} />}
              onClick={() => setCreating(true)}
            >
              {t('units.newUnit')}
            </Button>
          ) : undefined
        }
      />

      <div className="content">
        {canSeeHistory && (
          <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
            <Button variant={activeTab === 'units' ? 'primary' : 'ghost'} onClick={() => setTab('units')}>
              {t('units.tabUnits')}
            </Button>
            <Button variant={activeTab === 'history' ? 'primary' : 'ghost'} onClick={() => setTab('history')}>
              {t('units.tabHistory')}
            </Button>
          </div>
        )}

        {activeTab === 'history' ? (
          <AssemblyHistory />
        ) : (
          <>
            <p className="section-sub">{t('units.intro')}</p>

            <div className="filters">
              <Field label={t('common.searchLabel')} style={{ minWidth: 260, flex: 1 }}>
                <Input
                  placeholder={t('units.searchPlaceholder')}
                  icon={<Icon name="search" size={14} />}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </Field>
              <Field label={t('common.status')}>
                <Select value={status} onChange={(e) => setStatus(e.target.value as AssemblyStatus | '')}>
                  <option value="">{t('common.allFem')}</option>
                  {(['ACTIVE', 'INACTIVE', 'FERMEE'] as const).map((s) => <option key={s} value={s}>{t(`org.status.${s}`)}</option>)}
                </Select>
              </Field>
            </div>

            <div style={{ color: 'var(--ink-500)', fontSize: 13, marginBottom: 10 }}>
              {t('units.count', { count: rows.length })}
            </div>

            <div className="card" style={{ padding: 0 }}>
              <Table<UnitResponse>
                columns={cols}
                rows={rows}
                zebra
                empty={
                  <div className="empty">
                    <div className="icon-wrap"><Icon name="unit" size={26} /></div>
                    <h4>{t('units.noUnit')}</h4>
                    {/* RG-BQ-12 : la liste n'est plus scopée à un périmètre (lecture ouverte à
                        tout le ministère). Si `canCreate` est faux ici, ce n'est pas un refus de
                        droit — c'est qu'aucune ville n'existe encore où poser une assemblée. */}
                    <p>{canCreate ? t('units.createFirst') : t('units.noCityYet')}</p>
                  </div>
                }
              />
            </div>
          </>
        )}
      </div>

      <UnitFormModal
        open={creating}
        onClose={() => setCreating(false)}
        localities={localities}
        zones={zonesQ.data ?? []}
        countries={countriesQ.data ?? []}
        submitting={createM.isPending}
        onSubmit={(v) =>
          ministryId && createM.mutate({
            ministryId, localityId: v.localityId, name: v.name, leaderUserId: v.leaderUserId, language: v.language,
          })
        }
      />
      <UnitFormModal
        open={editing != null}
        onClose={() => setEditing(null)}
        localities={localities}
        zones={zonesQ.data ?? []}
        countries={countriesQ.data ?? []}
        unit={editing ?? undefined}
        submitting={updateM.isPending}
        onSubmit={(v) => editing && updateM.mutate({
          id: editing.id, name: v.name, localityId: v.localityId, language: v.language,
          // Le statut a son propre droit (contrat §8) : envoyé seulement s'il change.
          ...(v.active !== editing.active ? { active: v.active } : {}),
        })}
      />
      <ConfirmDelete
        open={toDelete != null}
        label={toDelete ? t('units.deleteLabel', { name: toDelete.name }) : ''}
        submitting={deleteM.isPending}
        onClose={() => setToDelete(null)}
        onConfirm={() => toDelete && deleteM.mutate(toDelete.id)}
      />
    </>
  );
}

/** Taille de page alignée sur le défaut serveur (`size=25`). */
const HISTORY_PER_PAGE = 25;

/** `Table` indexe ses lignes sur `id` — l'historique est identifié par l'assemblée créée. */
type HistoryRow = AssemblyCreationRow & { id: string };

/**
 * Palier C4 (JP 14/08) — onglet « Historique » : qui a créé quelle assemblée, et quand.
 *
 * <p>Le tri (plus récentes d'abord) et la pagination sont portés par le SERVEUR : on ne re-trie
 * rien localement, cela ne trierait que la page courante.
 */
function AssemblyHistory() {
  const { t, i18n } = useTranslation();
  const [page, setPage] = useState(0);

  const historyQ = useQuery({
    // Préfixe ['admin', 'units'] : la création d'une assemblée invalide aussi l'historique.
    queryKey: ['admin', 'units', 'history', page],
    // `ministryId` omis : le backend applique le périmètre de l'appelant (SUPER_ADMIN = tous les
    // ministères, SECRETARIAT = le sien).
    queryFn: () => listAssemblyHistory({ page, size: HISTORY_PER_PAGE }),
  });

  const dateLocale = (i18n.resolvedLanguage || i18n.language) === 'en' ? 'en-GB' : 'fr-FR';
  const fmtDate = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? t('common.none')
      : d.toLocaleString(dateLocale, {
          day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
        });
  };

  const rows: HistoryRow[] = (historyQ.data?.content ?? []).map((r) => ({ ...r, id: r.unitId }));
  const total = historyQ.data?.totalElements ?? 0;
  const pageCount = historyQ.data?.totalPages ?? 0;

  const cols: Column<HistoryRow>[] = [
    {
      label: t('common.name'),
      render: (r) => <span style={{ fontWeight: 500, color: 'var(--ink-900)' }}>{r.name}</span>,
    },
    { label: t('common.locality'), render: (r) => r.cityName ?? t('common.none') },
    { label: t('common.zone'), render: (r) => r.regionName ?? t('common.none') },
    { label: t('units.histColNation'), render: (r) => countryDisplayName({ name: r.nationName }) || t('common.none') },
    {
      label: t('units.histColCreatedBy'),
      // createdByName null = assemblée créée AVANT la migration org/18 : auteur inconnu, « — ».
      render: (r) =>
        r.createdByName == null ? (
          t('common.none')
        ) : (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            {r.createdByName}
            {r.createdByRole && <Badge tone="gray">{t(`roles.${r.createdByRole}`)}</Badge>}
          </span>
        ),
    },
    {
      label: t('common.date'),
      render: (r) => <span style={{ color: 'var(--ink-600)' }}>{fmtDate(r.createdAt)}</span>,
    },
  ];

  // En erreur (403, réseau…), on n'affiche NI le compteur NI l'état vide : « 0 création /
  // aucune assemblée créée » serait une affirmation fausse alors qu'on n'a simplement rien lu.
  if (historyQ.isError) {
    return (
      <>
        <p className="section-sub">{t('units.histIntro')}</p>
        <div className="card" style={{ padding: 0 }}>
          <div className="empty">
            <div className="icon-wrap"><Icon name="unit" size={26} /></div>
            <h4>{t('units.histLoadFailed')}</h4>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <p className="section-sub">{t('units.histIntro')}</p>

      <div style={{ color: 'var(--ink-500)', fontSize: 13, marginBottom: 10 }}>
        {historyQ.isLoading ? t('common.loading') : t('units.histCount', { count: total })}
      </div>

      <div className="card" style={{ padding: 0 }}>
        <Table<HistoryRow>
          columns={cols}
          rows={rows}
          zebra
          empty={
            <div className="empty">
              <div className="icon-wrap"><Icon name="unit" size={26} /></div>
              <h4>{t('units.histEmpty')}</h4>
              <p>{t('units.histEmptyHint')}</p>
            </div>
          }
        />
        {total > 0 && (
          <Pagination
            page={page + 1}
            pageCount={pageCount}
            total={total}
            perPage={HISTORY_PER_PAGE}
            onPage={(p) => setPage(p - 1)}
          />
        )}
      </div>
    </>
  );
}

/** Debounce minimal — cette surface n'a pas de hook dédié (contrairement à shephr-webapp). */
function useDebouncedValue(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/**
 * Région « fictive » de la cascade : une VILLE peut n'être rattachée à aucune région (création
 * SUPER_ADMIN). Sans cette entrée, ces villes seraient injoignables. Le choix n'apparaît que
 * s'il existe au moins une ville orpheline. Miroir exact du `NO_ZONE` mobile.
 */
const NO_ZONE = '__no_zone__';

function UnitFormModal({
  open,
  onClose,
  localities,
  zones,
  countries,
  unit,
  submitting,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  localities: LocalityResponse[];
  zones: ZoneResponse[];
  countries: CountryResponse[];
  unit?: UnitResponse;
  submitting: boolean;
  onSubmit: (v: { localityId: string; name: string; active: boolean; leaderUserId?: string; language: Language }) => void;
}) {
  const { t, i18n } = useTranslation();
  // Charge les coordonnées de support et fait re-rendre quand elles arrivent : `contactMailto` /
  // `contactWhatsapp` lisent une valeur SYNCHRONE alimentée par ce hook.
  useContactSettings();
  const isEdit = unit != null;
  // JP 29/12 (contrat §8) : l'interrupteur n'apparaît qu'à qui peut changer le statut, d'après le serveur.
  const rightsQ = useQuery({
    queryKey: ['org', 'assembly', unit?.id],
    queryFn: () => getAssembly(unit!.id),
    enabled: open && isEdit,
    retry: false,
  });
  const canToggle = isEdit && (rightsQ.data?.actions.changeStatus || rightsQ.data?.actions.reopen);
  const [localityId, setLocalityId] = useState('');
  // Cascade Pays → Région → Ville (JP 16/08, parité mobile) : la liste à plat des villes du
  // ministère est trop longue et ambiguë (homonymes d'une nation à l'autre). Seule la VILLE
  // (`localityId`) part au serveur — pays et région ne servent qu'à filtrer.
  const [countryId, setCountryId] = useState('');
  const [zoneId, setZoneId] = useState('');
  const [name, setName] = useState('');
  const [active, setActive] = useState(true);
  const [language, setLanguage] = useState<Language>('FR');
  const [leaderId, setLeaderId] = useState('');
  const [leaderQuery, setLeaderQuery] = useState('');

  useEffect(() => {
    if (open) {
      if (unit) {
        // Édition : on remonte la chaîne depuis la ville de l'assemblée.
        const loc = localities.find((l) => l.id === unit.localityId);
        const z = loc?.zoneId ?? '';
        setZoneId(z || (loc ? NO_ZONE : ''));
        setCountryId(z ? zones.find((zz) => zz.id === z)?.countryId ?? '' : '');
        setLocalityId(unit.localityId);
      } else {
        // Création : on présélectionne les niveaux à choix unique (ministère mono-nation),
        // jamais la ville — c'est LE choix que la personne doit poser elle-même. L'ancien
        // `localities[0]` préchoisissait une ville arbitraire de la liste à plat.
        const c = countries.length === 1 ? countries[0].id : '';
        const zs = c ? zones.filter((z) => z.countryId === c) : [];
        setCountryId(c);
        setZoneId(zs.length === 1 ? zs[0].id : '');
        setLocalityId('');
      }
      setName(unit?.name ?? '');
      setActive(unit?.active ?? true);
      setLanguage(unit?.language ?? 'FR');
      setLeaderId(''); setLeaderQuery('');
    }
  }, [open, unit, localities, zones, countries]);

  const countryOptions = useMemo(
    () => toCountryOptions(countries, i18n.language),
    [countries, i18n.language],
  );
  const zoneOptions = useMemo(() => {
    const list = zones
      .filter((z) => z.countryId === countryId)
      .map((z) => ({ id: z.id, label: z.name }));
    return localities.some((l) => !l.zoneId)
      ? [...list, { id: NO_ZONE, label: t('geoPicker.noZone') }]
      : list;
  }, [zones, localities, countryId, t]);
  const localityOptions = useMemo(
    () => localities
      .filter((l) => (zoneId === NO_ZONE ? !l.zoneId : l.zoneId === zoneId))
      .map((l) => ({ id: l.id, label: l.name })),
    [localities, zoneId],
  );

  const pickCountry = (id: string) => {
    setCountryId(id);
    // Changer de nation invalide la région ET la ville déjà choisies.
    const zs = zones.filter((z) => z.countryId === id);
    setZoneId(zs.length === 1 ? zs[0].id : '');
    setLocalityId('');
  };

  // RG-BQ-12 : le responsable est FACULTATIF. Omis, le créateur devient responsable de l'assemblée
  // (et passe DIRIGEANT_UNITE s'il était MEMBRE) — le code `UNIT_LEADER_REQUIRED` n'existe plus.
  const canPickLeader = !isEdit;
  // Recherche serveur : l'annuaire d'un ministère ne se charge pas en entier (cf. Utilisateurs).
  const debouncedLeaderQuery = useDebouncedValue(leaderQuery, 300);
  const leadersQ = useQuery({
    queryKey: ['admin', 'user-search', debouncedLeaderQuery],
    queryFn: () => listUsers({ search: debouncedLeaderQuery, active: true, size: 10 }),
    enabled: canPickLeader && debouncedLeaderQuery.trim().length >= 2,
  });
  const leaders = leadersQ.data?.content ?? [];

  const valid = name.trim().length > 0 && localityId !== '';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isEdit ? t('units.editTitle') : t('units.newTitle')}
      sub={isEdit ? undefined : t('units.newSub')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            disabled={!valid || submitting}
            onClick={() => onSubmit({
              localityId, name: name.trim(), active, language,
              leaderUserId: canPickLeader ? leaderId || undefined : undefined,
            })}
          >
            {submitting ? t('common.saving') : isEdit ? t('common.save') : t('common.create')}
          </Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* Trois listes déroulantes cherchables (`Picker`) plutôt qu'un `<select>` de toutes les
            villes : le référentiel en compte des centaines. Chaque niveau reste désactivé tant
            que celui du dessus n'est pas choisi — même cascade que l'onboarding et le mobile. */}
        <Field label={t('common.country')}>
          <Picker
            value={countryId}
            onChange={pickCountry}
            options={countryOptions}
            placeholder={t('common.choose')}
          />
        </Field>
        <Field label={t('common.zone')}>
          <Picker
            value={zoneId}
            onChange={(id) => { setZoneId(id); setLocalityId(''); }}
            options={zoneOptions}
            placeholder={t('common.choose')}
            disabled={!countryId}
          />
        </Field>
        <Field label={t('common.locality')}>
          <Picker
            value={localityId}
            onChange={setLocalityId}
            options={localityOptions}
            placeholder={t('common.choose')}
            disabled={!zoneId}
          />
          {/* RG-BQ-12 : la VILLE, elle, reste fermée (secrétariat / back-office). Qui ne trouve
              pas la sienne contacte le support — coordonnées servies par GET /api/app/contact,
              donc modifiables sans redéployer. */}
          {!isEdit && (
            <p style={{ margin: '6px 0 0', fontSize: 12.5, color: 'var(--ink-500)' }}>
              {t('units.cityMissingHint')}{' '}
              <a href={contactMailto(t('units.cityMissingSubject'))} style={{ color: 'var(--green-700, #1E3A2F)' }}>
                {t('units.contactSupport')}
              </a>
              {' · '}
              <a href={contactWhatsapp(t('units.cityMissingSubject'))} target="_blank" rel="noreferrer" style={{ color: 'var(--green-700, #1E3A2F)' }}>
                {t('units.contactWhatsapp')}
              </a>
            </p>
          )}
        </Field>
        <Field label={t('units.nameLabel')}>
          <Input placeholder={t('units.namePlaceholder')} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {/* D-ETU-24 (JP 21/10) : langue de l'assemblée — choisit la version des unités d'étude
            proposée (D-ETU-26). Mêmes droits que le reste de la fiche. */}
        <Field label={t('units.languageLabel')} hint={t('units.languageHint')}>
          <Select value={language} onChange={(e) => setLanguage(e.target.value as Language)}>
            {UNIT_LANGUAGES.map((l) => (
              <option key={l} value={l}>{t(`units.languages.${l}`)}</option>
            ))}
          </Select>
        </Field>
        {/* RG-BQ-12 — responsable FACULTATIF : sans choix, le créateur devient responsable. */}
        {canPickLeader && (
          <Field label={t('units.leaderLabel')} hint={t('units.leaderOptionalHint')}>
            <div style={{ display: 'grid', gap: 6 }}>
              <Input
                placeholder={t('units.leaderSearchPlaceholder')}
                value={leaderQuery}
                onChange={(e) => { setLeaderQuery(e.target.value); setLeaderId(''); }}
              />
              {leadersQ.isFetching && <span className="section-sub">{t('common.loading')}</span>}
              {!leadersQ.isFetching && debouncedLeaderQuery.trim().length >= 2 && leaders.length === 0 && (
                <span className="section-sub">{t('units.leaderNoResult')}</span>
              )}
              {leaders.map((u) => (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => { setLeaderId(u.id); setLeaderQuery(u.fullName); }}
                  style={{
                    textAlign: 'left', padding: '8px 10px', borderRadius: 8, cursor: 'pointer',
                    border: `1px solid ${leaderId === u.id ? 'var(--green-800)' : 'var(--line)'}`,
                    background: leaderId === u.id ? 'var(--paper-2, #faf7f0)' : 'transparent',
                    fontFamily: 'var(--font-sans)', fontSize: 13.5, color: 'var(--ink-700)',
                  }}
                >
                  {u.fullName}
                  <span style={{ color: 'var(--ink-400)' }}> · {u.username ?? u.email ?? ''}</span>
                </button>
              ))}
            </div>
          </Field>
        )}
        {canToggle && (
          <Field label={t('common.status')}>
            <Toggle checked={active} onChange={setActive} label={active ? t('common.activeFem') : t('common.inactiveFem')} />
          </Field>
        )}
      </div>
    </Modal>
  );
}
