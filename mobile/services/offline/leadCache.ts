import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import {
  cityJournalAccessDenied,
  ENTITLEMENT_HIERARCHIE_SUIVI,
  hierarchyAccessDenied,
  studyCityAccessDenied,
} from '@/services/entitlementsApi';
import { cacheKey, removeFromCacheIndex, touchCacheIndex } from '@/services/offline/lotKit';
import { getNetworkSnapshot, useNetworkStatus } from '@/services/offline/network';
import { listOwnedResources, readOwned, removeOwned, subscribeOwned, writeOwned } from '@/services/offline/ownedStore';
import { offersEnabled, useOffersEnabled } from '@/services/offersSwitch';
import { offlineDateParams } from '@/services/offline/syncStatus';
import { useOfflineResource, type OfflineResourceState } from '@/services/offline/useOfflineResource';

/**
 * D-HL-37 / D-HL-38 (JP 08/12, chantier « hors-ligne total », lot OFF-6, contrat 07_12_2026/06 §5) — LECTURES DE
 * PILOTAGE hors ligne : noms des ressources `lead.*`, fraîcheurs, primitive d'écran {@link useLeadResource} (local
 * d'abord, « Données du {date} », index LRU) et MÉMOIRE DES VERROUS `lead.locks` (Caleb ; Néhémie par ville et par
 * onglet).
 *
 * <p>⚠ Préfixe `lead.*`, JAMAIS `goals.*` : la tâche `goals.mine` (OFF-4) efface les `goals.*` d'un compte sans
 * assemblée (cas L9). Tout agrégat et tout droit viennent du serveur : la dernière valeur reçue s'affiche, jamais
 * recalculée sur le téléphone. Un verrou reçu du serveur n'est JAMAIS levé par le cache : seule une réponse 200
 * l'enlève.
 */

// ─── Fraîcheurs (contrat §5.1) ──────────────────────────────────────────────────────────────────

export const LEAD_AGE_SHORT = 10 * 60_000;
export const LEAD_AGE_MID = 30 * 60_000;
export const LEAD_AGE_LONG = 6 * 3600_000;

// ─── Index LRU (D-HL-35 : B recopie ces deux noms, sans importer ce fichier) ──────────────────────

export const LEAD_STATS_INDEX = 'lead.stats-idx';
export const LEAD_DETAILS_INDEX = 'lead.details-idx';
export const LEAD_STATS_MAX = 24;
export const LEAD_DETAILS_MAX = 40;

// ─── Ressources fixes ───────────────────────────────────────────────────────────────────────────

export const LEAD_HIER_TREE = 'lead.hier.tree';
export const LEAD_HIER_SUPERVISION = 'lead.hier.supervision';
export const LEAD_HIER_PERSONAL = 'lead.hier.personal';
export const LEAD_ORG_COUNTRIES = 'lead.org.countries';
export const LEAD_ORG_ZONES = 'lead.org.zones';
export const LEAD_ORG_LOCALITIES = 'lead.org.localities';
export const LEAD_ORG_UNITS = 'lead.org.units';
export const LEAD_ORG_UNASSIGNED = 'lead.org.unassigned';
export const LEAD_MEMBERS_CONTEXT = 'lead.members.context';
export const LEAD_HOME_CITIES = 'lead.home.cities';
/** Mes dons seuls (JP 30/12) ; clé changée pour ne plus relire l'ancien total de périmètre d'un trésorier. */
export const LEAD_HOME_DONATIONS = 'lead.home.donations.mine';
export const LEAD_LOCKS = 'lead.locks';

/** Ressource neutre d'un hook désactivé (jamais lue ni écrite). */
const DISABLED = 'lead.disabled';

const yearPart = (year: number | null | undefined) => (typeof year === 'number' && Number.isFinite(year) ? String(year) : 'cur');
const id = (v: string | null | undefined) => (v ?? '').toLowerCase();

export const leadGoalsPerimeter = (year: number | null | undefined) => `lead.goals.perimeter.${yearPart(year)}`;
export const leadGoalsGlobal = (year: number | null | undefined) => `lead.goals.global.${yearPart(year)}`;
export const leadGoalsNations = (year: number | null | undefined) => `lead.goals.nations.${yearPart(year)}`;
export const leadGoalsUnits = (year: number | null | undefined) => `lead.goals.units.${yearPart(year)}`;
export const leadGoalsAgg = (level: string, entityId: string, year: number | null | undefined) =>
  cacheKey('lead.goals.agg', { level, entityId: id(entityId), year: yearPart(year) });
export const leadGoalsUnit = (unitId: string, year: number | null | undefined) =>
  cacheKey('lead.goals.unit', { unitId: id(unitId), year: yearPart(year) });
export const leadGoalsMembers = (unitId: string, year: number | null | undefined) =>
  cacheKey('lead.goals.members', { unitId: id(unitId), year: yearPart(year) });
export const leadGoalsRegions = (nationId: string, year: number | null | undefined) =>
  cacheKey('lead.goals.regions', { nationId: id(nationId), year: yearPart(year) });
export const leadMembersList = (placeNodeId: string | null | undefined, search: string | null | undefined) =>
  cacheKey('lead.members.list', { placeNodeId: id(placeNodeId), search: (search ?? '').trim().toLowerCase() });
export const leadMembersSubmission = (placeNodeId: string | null | undefined, search: string | null | undefined) =>
  cacheKey('lead.members.submission', { placeNodeId: id(placeNodeId), search: (search ?? '').trim().toLowerCase() });
export const leadMembersGoals = (memberId: string, year: number | null | undefined) =>
  cacheKey('lead.members.goals', { memberId: id(memberId), year: yearPart(year) });

/** Statistiques de « Vie de mon leadership » (`kind` ∈ asm, events, study, studyov, teach). */
export const leadStats = (kind: 'asm' | 'events' | 'study' | 'studyov' | 'teach', params: Record<string, unknown>) =>
  cacheKey('lead.stats', { kind, ...params });

const UUID = /^[a-f0-9-]{36}$/;

/**
 * Vue du « Suivi de la ville » (`kind` ∈ ov, members, stats, journal). Seule ressource à porter l'identifiant brut
 * (minuscule, validé) : la mémoire des verrous retire les vues d'une ville par ce préfixe. Identifiant invalide → null
 * (pas de cache, lecture réseau seule).
 */
export function leadCityResource(
  localityId: string | null | undefined,
  kind: 'ov' | 'members' | 'stats' | 'journal',
  params: Record<string, unknown>,
): string | null {
  const city = id(localityId);
  if (!UUID.test(city)) return null;
  return cacheKey(`lead.city.${city}`, { kind, ...params });
}

// ─── Mémoire des verrous (D-HL-38, contrat §5.4) ────────────────────────────────────────────────

export type CityLockTab = 'study' | 'journal';

export interface LeadLocks {
  /** Caleb : présent = verrouillé (date du constat serveur). */
  caleb: string | null;
  /** Néhémie : par ville (id minuscule), par onglet. */
  cities: Record<string, { study?: string; journal?: string }>;
}

const EMPTY_LOCKS: LeadLocks = { caleb: null, cities: {} };

function isLocks(v: unknown): v is LeadLocks {
  const o = v as LeadLocks | null;
  return !!o && typeof o === 'object' && (o.caleb === null || typeof o.caleb === 'string') && !!o.cities && typeof o.cities === 'object';
}

const lockChains = new Map<string, Promise<unknown>>();

/** Mutation sérialisée de `lead.locks` (une chaîne par compte) ; n'écrit que si la valeur change. Ne lève jamais. */
function mutateLocks(ownerId: string, mutator: (l: LeadLocks) => LeadLocks): Promise<void> {
  const run = (lockChains.get(ownerId) ?? Promise.resolve()).then(async () => {
    try {
      const env = await readOwned<LeadLocks>(ownerId, LEAD_LOCKS);
      const prev = env && isLocks(env.value) ? env.value : EMPTY_LOCKS;
      const next = mutator(prev);
      if (JSON.stringify(next) !== JSON.stringify(prev)) await writeOwned<LeadLocks>(ownerId, LEAD_LOCKS, next);
    } catch {
      // Jamais bloquant.
    }
  });
  const settled = run.catch(() => undefined);
  lockChains.set(ownerId, settled);
  return settled;
}

/**
 * Retire les ressources dont le nom commence par `prefix` et les sort de l'index `lead.stats-idx`. Étape F (avenant
 * A5) : l'index est réécrit par `lotKit.removeFromCacheIndex`, SUR LA CHAÎNE de `touchCacheIndex` — une inscription
 * concurrente n'est plus perdue (sinon une ressource réécrite par une requête en vol restait hors de tout index,
 * jamais évincée). Les ressources hors index de même préfixe sont retirées ensuite (balayage `listOwnedResources`).
 */
async function purgeStats(ownerId: string, prefix: string): Promise<void> {
  try {
    await removeFromCacheIndex(ownerId, LEAD_STATS_INDEX, (r) => r.startsWith(prefix));
    const names = await listOwnedResources(ownerId);
    for (const n of names.filter((x) => x.startsWith(prefix))) await removeOwned(ownerId, n);
  } catch {
    // Jamais bloquant : au pire, l'écran garde des chiffres que le verrou masque de toute façon.
  }
}

/** Caleb refusé (droit personnel sans HIERARCHIE_SUIVI, ou 403 sur une route de statistiques). */
export async function markCalebLocked(ownerId: string): Promise<void> {
  await mutateLocks(ownerId, (l) => (l.caleb ? l : { ...l, caleb: new Date().toISOString() }));
  await purgeStats(ownerId, 'lead.stats.');
}

/** Droits personnels reçus (200) : seul ce constat lève ou pose le verrou Caleb (contrat §5.4). */
export async function applyPersonalEntitlements(ownerId: string, codes: readonly string[]): Promise<void> {
  if (!offersEnabled()) return; // JP 29/12 : offres coupées, un code absent ne verrouille rien
  if (codes.includes(ENTITLEMENT_HIERARCHIE_SUIVI)) {
    await mutateLocks(ownerId, (l) => (l.caleb === null ? l : { ...l, caleb: null }));
  } else {
    await markCalebLocked(ownerId);
  }
}

/**
 * Ville refusée sur un onglet (403 `ETUDE_SUIVI` / `JOURNAL`). Les vues gardées de la ville sont TOUTES retirées : le
 * nom d'une vue ne dit pas son onglet (paramètres hachés) — choix permis par le contrat §5.4 (« toutes celles de la
 * ville si l'onglet n'est pas identifiable ») ; une vue d'un autre onglet se relit au réseau suivant.
 */
export async function markCityLocked(ownerId: string, localityId: string, tab: CityLockTab): Promise<void> {
  const city = id(localityId);
  if (!UUID.test(city)) return;
  const now = new Date().toISOString();
  await mutateLocks(ownerId, (l) =>
    l.cities[city]?.[tab] ? l : { ...l, cities: { ...l.cities, [city]: { ...l.cities[city], [tab]: now } } },
  );
  await purgeStats(ownerId, `lead.city.${city}.`);
}

/** 200 sur une route de la ville et de l'onglet : la marque de l'onglet est retirée. */
export async function clearCityLock(ownerId: string, localityId: string, tab: CityLockTab): Promise<void> {
  const city = id(localityId);
  await mutateLocks(ownerId, (l) => {
    const entry = l.cities[city];
    if (!entry?.[tab]) return l;
    const rest = { ...entry };
    delete rest[tab];
    const cities = { ...l.cities };
    if (Object.keys(rest).length === 0) delete cities[city];
    else cities[city] = rest;
    return { ...l, cities };
  });
}

/** Lecture de `lead.locks` du compte connecté ; `null` tant que la relecture locale n'est pas faite. */
export function useLeadLocks(): LeadLocks | null {
  const offers = useOffersEnabled();
  const { me } = useAuth();
  const ownerId = me?.id ?? null;
  const [state, setState] = useState<{ ownerId: string | null; locks: LeadLocks } | null>(null);
  useEffect(() => {
    if (!ownerId) return;
    let active = true;
    const read = async () => {
      const env = await readOwned<LeadLocks>(ownerId, LEAD_LOCKS);
      if (active) setState({ ownerId, locks: env && isLocks(env.value) ? env.value : EMPTY_LOCKS });
    };
    void read();
    const unsubscribe = subscribeOwned((o, r) => {
      if (o === ownerId && r === LEAD_LOCKS) void read();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [ownerId]);
  // JP 29/12 (§10.4) : offres coupées, les verrous gardés sur le téléphone sont ignorés (pas effacés), même hors ligne.
  if (!offers) return EMPTY_LOCKS;
  return state && state.ownerId === ownerId ? state.locks : null;
}

/** Verrou Néhémie mémorisé pour une ville et un onglet. */
export function cityLocked(locks: LeadLocks | null, localityId: string | null | undefined, tab: CityLockTab): boolean {
  if (!locks || !localityId) return false;
  return !!locks.cities[id(localityId)]?.[tab];
}

// ─── Primitive d'écran (contrat §5.2) ───────────────────────────────────────────────────────────

export type LeadLockSpec = { kind: 'caleb' } | { kind: 'city'; localityId: string; tab: CityLockTab };

export interface LeadResourceOptions<T> {
  maxAgeMs: number;
  /** Inscrit la ressource dans l'index LRU correspondant (confort, D-HL-35 niveau 3). */
  lru?: 'stats' | 'details';
  enabled?: boolean;
  revalidateOnFocus?: boolean;
  /** Verrou à mémoriser sur un 403 de droit (et à lever sur un 200, pour une ville). */
  lock?: LeadLockSpec;
  /** Après une réponse 200 (ex. droits personnels → `applyPersonalEntitlements`). */
  onFetched?: (ownerId: string, value: T) => Promise<void>;
}

/**
 * `useOfflineResource` (socle, inchangé) + inscription LRU à chaque donnée affichée + mémoire des verrous sur un 403 de
 * droit. `resource` null = désactivé (pas de lecture locale ni réseau). `fetcher({ timeout })` appelle le service avec
 * `{ timeout }`.
 */
export function useLeadResource<T>(
  resource: string | null,
  fetcher: (opts: { timeout: number }) => Promise<T>,
  options: LeadResourceOptions<T>,
): OfflineResourceState<T> {
  const { me } = useAuth();
  const ownerId = me?.id ?? null;
  const enabled = (options.enabled ?? true) && resource !== null;
  const { lock, onFetched, lru } = options;
  const lockKind = lock?.kind ?? null;
  const lockCity = lock?.kind === 'city' ? lock.localityId : null;
  const lockTab = lock?.kind === 'city' ? lock.tab : null;

  const wrapped = useCallback(
    async (opts: { timeout: number }): Promise<T> => {
      try {
        const value = await fetcher(opts);
        if (ownerId) {
          if (lockKind === 'city' && lockCity && lockTab) await clearCityLock(ownerId, lockCity, lockTab);
          if (onFetched) await onFetched(ownerId, value);
        }
        return value;
      } catch (e) {
        if (ownerId) {
          if (lockKind === 'caleb' && hierarchyAccessDenied(e)) await markCalebLocked(ownerId);
          if (lockKind === 'city' && lockCity && lockTab) {
            if (lockTab === 'study' && studyCityAccessDenied(e)) await markCityLocked(ownerId, lockCity, 'study');
            if (lockTab === 'journal' && cityJournalAccessDenied(e)) await markCityLocked(ownerId, lockCity, 'journal');
          }
        }
        throw e;
      }
    },
    [fetcher, ownerId, lockKind, lockCity, lockTab, onFetched],
  );

  const state = useOfflineResource<T>(enabled && resource ? resource : DISABLED, wrapped, {
    enabled,
    maxAgeMs: options.maxAgeMs,
    revalidateOnFocus: options.revalidateOnFocus,
  });

  // Revue OFF-6 (étape F) : EN LIGNE, un écran de pilotage relit le serveur à CHAQUE ouverture, comme avant OFF-6
  // (la donnée gardée s'affiche d'abord) — `revalidateOnFocus: false` + `maxAgeMs` ne bornent plus que les retours de
  // focus. Sans effet hors ligne (« Données du … »). Les écrans qui revalident déjà à chaque focus n'en ont pas besoin.
  const refreshRef = useRef(state.refresh);
  useEffect(() => {
    refreshRef.current = state.refresh;
  }, [state.refresh]);
  const mountRefresh = options.revalidateOnFocus === false;
  useEffect(() => {
    if (!mountRefresh || !enabled || !ownerId || !resource) return;
    if (!getNetworkSnapshot().netOnline) return;
    void refreshRef.current();
  }, [mountRefresh, enabled, ownerId, resource]);

  const shown = state.data !== null;
  const savedAt = state.savedAt;
  useEffect(() => {
    if (!lru || !ownerId || !resource || !enabled || !shown) return;
    const index = lru === 'stats' ? LEAD_STATS_INDEX : LEAD_DETAILS_INDEX;
    void touchCacheIndex(ownerId, index, resource, lru === 'stats' ? LEAD_STATS_MAX : LEAD_DETAILS_MAX);
  }, [lru, ownerId, resource, enabled, shown, savedAt]);

  return state;
}

/**
 * Ligne d'état hors ligne d'une lecture de pilotage (contrat §5.2) : hors ligne et donnée présente → « Données du
 * {date} » ; hors ligne et rien de gardé → « Pas encore enregistré sur ce téléphone… » ; en ligne → null.
 */
export function useLeadOfflineLine(state: Pick<OfflineResourceState<unknown>, 'data' | 'savedAt'> | null): string | null {
  const { t } = useLanguage();
  const { online } = useNetworkStatus();
  if (online || !state) return null;
  if (state.data === null) return t('offline.lead.notOnPhone');
  const params = offlineDateParams(state.savedAt);
  return params ? t('offline.savedAt', { date: t('offline.dateAt', params) }) : null;
}
