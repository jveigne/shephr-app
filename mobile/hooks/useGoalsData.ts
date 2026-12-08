import { useCallback, useMemo } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import {
  fetchMyMemberPledges,
  getActiveGoal,
  getMyMemberProgress,
  type ActiveGoal,
  type GoalCategory,
  type MyProgressResponse,
  type PledgeResponse,
  type ProgressResponse,
} from '@/services/goalsApi';
import { useOfflineResource } from '@/services/offline/useOfflineResource';
import { useOutbox } from '@/services/offline/outbox';
import {
  GOALS_ACTIVE_MAX_AGE_MS,
  GOALS_ACTIVE_RESOURCE,
  GOALS_YEAR_MAX_AGE_MS,
  goalsLocal,
  goalsPledgesResource,
  goalsProgressResource,
  overlayGoals,
  type LocalGoalsObject,
} from '@/services/offline/goalsLocal';

export type GoalsError = 'NO_GOAL' | 'NO_UNIT' | 'OTHER' | null;

/** Ligne d'engagement par catégorie : pledge (éventuel) + versé (UC-DIR-08). */
export interface GoalLine {
  category: GoalCategory;
  pledge: PledgeResponse | null;
  /** Dernier ÉTAT déclaré (Lot P1 — montant pour CURRENCY, nombre pour COUNT), pas une somme. */
  achieved: number;
  /** Cible déclarée (targetAmount ou targetCount selon le type). */
  target: number | null;
  /** D-HL-16 (JP 07/12, lot OFF-4) : engagement saisi sur ce téléphone, pas encore accepté (« En attente d'envoi »). */
  pending?: boolean;
}

export interface GoalsData {
  goal: ActiveGoal | null;
  pledges: PledgeResponse[];
  progressByPledge: Record<string, ProgressResponse[]>;
  lines: GoalLine[];
  /** Soumis = au moins un pledge et tous verrouillés (RG-BQ-06) — soumission locale en attente comprise. */
  submitted: boolean;
  /**
   * Au moins un de mes engagements est encore modifiable — server-driven (`PledgeResponse.editable`).
   * ⚠ Ne PAS remplacer par un calcul local de la date limite : le SECRETARIAT et le LEADER passent
   * outre côté serveur, et un calcul local leur masquerait les boutons à tort.
   */
  anyEditable: boolean;
  loading: boolean;
  error: GoalsError;
  reload: () => Promise<void>;
  // ─── Lot OFF-4 (JP 07/12) : état hors ligne, en plus de la forme historique ───
  /** Soumission faite sur ce téléphone, pas encore acceptée (« Soumis — en attente d'envoi »). */
  submitPending: boolean;
  /** Ids d'avancements affichés avec une écriture locale en attente (ajout `l-…`, correction). */
  pendingProgressIds: Set<string>;
  /** Écritures locales de l'année (en attente ou refusées « Non envoyé »). */
  localItems: LocalGoalsObject[];
  /** Date de la plus ancienne donnée du serveur affichée (« Données du {date} » hors ligne). */
  savedAt: string | null;
}

function classifyError(e: any): GoalsError {
  const status = e?.response?.status;
  const code: string = e?.response?.data?.error ?? '';
  const message: string = e?.response?.data?.message ?? '';
  if (status === 404) return 'NO_GOAL';
  if (code === 'USER_NO_GOAL_UNIT' || code === 'NO_ASSEMBLY_ATTACHMENT') return 'NO_UNIT';
  if (status === 400 && /goal unit/i.test(message)) return 'NO_UNIT';
  if (message.includes('USER_NO_GOAL_UNIT') || message.includes('NO_ASSEMBLY_ATTACHMENT')) return 'NO_UNIT';
  return 'OTHER';
}

export function pledgeTarget(p: PledgeResponse | null): number | null {
  if (!p) return null;
  return p.targetAmount ?? p.targetCount ?? null;
}

/**
 * Lot P1 (décision #13) : chaque avancement est une déclaration d'ÉTAT — le versé est la
 * déclaration la plus récente (progressDate puis createdAt), pas la somme des saisies.
 */
export function progressTotal(items: ProgressResponse[]): number {
  if (items.length === 0) return 0;
  const latest = items.reduce((a, b) => {
    if (b.progressDate !== a.progressDate) return b.progressDate > a.progressDate ? b : a;
    return (b.createdAt ?? '') > (a.createdAt ?? '') ? b : a;
  });
  return latest.amount ?? latest.count ?? 0;
}

const EMPTY_PLEDGES: PledgeResponse[] = [];
const EMPTY_PROGRESS: MyProgressResponse[] = [];

/**
 * MES objectifs personnels — un seul mode depuis le chantier « objectifs individuels » (JP 16/08).
 *
 * <p>RG-BQ-01/11 : un engagement appartient à une PERSONNE, dirigeant compris. L'ancien mode
 * « engagements de mon assemblée » (`getMyPledges` / `getMyProgress`, paramètres `member` et
 * `unitId`) a disparu avec les routes qu'il appelait — tout compte rattaché lit et écrit ici.
 *
 * <p>RG-HL-40 / D-HL-24 (JP 07/12, lot OFF-4, contrat 07_12_2026/04 §7.3) — LOCAL D'ABORD : le But actif (6 h), mes
 * engagements et mes avancements de l'année (10 min) sont lus sur le téléphone (`useOfflineResource`), puis revalidés
 * en arrière-plan ; un écran ne bloque plus jamais sur le réseau. Les écritures faites sur ce téléphone et pas encore
 * acceptées (`goals.local`) sont SUPERPOSÉES : engagement local à la place de celui du serveur (ou pseudo-engagement
 * `l-…`), ajouts / corrections / suppressions d'avancements, soumission en attente (engagements affichés verrouillés).
 * `editable` / `locked` restent ceux du serveur (dernière valeur reçue) — jamais recalculés.
 */
export function useGoalsData(selectedYear?: number | null): GoalsData {
  const { me } = useAuth();
  const active = useOfflineResource<ActiveGoal>(
    GOALS_ACTIVE_RESOURCE,
    ({ timeout }) => getActiveGoal({ timeout }),
    { maxAgeMs: GOALS_ACTIVE_MAX_AGE_MS, revalidateOnFocus: false },
  );
  const goal = active.data;
  // Annualisation Lot 4.6 : année sélectionnée (défaut = année courante du Goal).
  const year = selectedYear ?? goal?.currentYear ?? null;
  const yearOn = year != null;
  const pledgesRes = useOfflineResource<PledgeResponse[]>(
    goalsPledgesResource(year ?? 0),
    ({ timeout }) => fetchMyMemberPledges(year ?? undefined, { timeout }),
    { enabled: yearOn, maxAgeMs: GOALS_YEAR_MAX_AGE_MS, revalidateOnFocus: false },
  );
  // Lot 4.3 : un seul appel /member/me/progress remplace un listProgress par pledge.
  const progressRes = useOfflineResource<MyProgressResponse[]>(
    goalsProgressResource(year ?? 0),
    ({ timeout }) => getMyMemberProgress(year ?? undefined, { timeout }),
    { enabled: yearOn, maxAgeMs: GOALS_YEAR_MAX_AGE_MS, revalidateOnFocus: false },
  );

  const store = goalsLocal.use();
  // Ré-affichage à chaque mouvement de la file : un ajout local n'est plus modifiable dès qu'il a été tenté.
  const outbox = useOutbox();
  const mine = !!me?.id && store.ownerId === me.id;

  const serverPledges = pledgesRes.data ?? EMPTY_PLEDGES;
  const serverProgress = progressRes.data ?? EMPTY_PROGRESS;
  const overlay = useMemo(
    () => overlayGoals(year, serverPledges, serverProgress, mine ? store.value : { pledges: {}, progress: {}, submits: {} }),
    // `outbox` : recalcul de `editable` des ajouts locaux (jamais tenté / tenté).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [year, serverPledges, serverProgress, mine, store.value, outbox],
  );

  const { refresh: refreshActive } = active;
  const { refresh: refreshPledges } = pledgesRes;
  const { refresh: refreshProgress } = progressRes;
  const reload = useCallback(async () => {
    await refreshActive();
    if (yearOn) await Promise.all([refreshPledges(), refreshProgress()]);
  }, [refreshActive, refreshPledges, refreshProgress, yearOn]);

  const categories = [...(goal?.categories ?? [])].sort((a, b) => a.displayOrder - b.displayOrder);
  const lines: GoalLine[] = categories.map((category) => {
    const pledge = overlay.pledges.find((p) => p.categoryId === category.id) ?? null;
    return {
      category,
      pledge,
      achieved: pledge ? progressTotal(overlay.progressByPledge[pledge.id] ?? []) : 0,
      target: pledgeTarget(pledge),
      pending: overlay.pendingCategoryIds.has(category.id),
    };
  });

  const pledges = overlay.pledges;
  const submitted = pledges.length > 0 && pledges.every((p) => p.locked);
  const anyEditable = pledges.some((p) => p.editable === true);

  // RG-HL-40 : un indicateur seulement sans AUCUNE donnée locale ; une erreur seulement si la donnée manque.
  const loading = active.loading || (yearOn && (pledgesRes.loading || progressRes.loading));
  let error: GoalsError = null;
  if (!goal) {
    error = active.error ? classifyError(active.error) : active.refused ? 'OTHER' : null;
  } else if (!pledgesRes.data && pledgesRes.error && overlay.items.length === 0) {
    error = classifyError(pledgesRes.error);
  }
  const dates = [active.savedAt, yearOn ? pledgesRes.savedAt : null, yearOn ? progressRes.savedAt : null].filter(
    (d): d is string => !!d,
  );
  const savedAt = dates.length > 0 ? dates.reduce((a, b) => (a < b ? a : b)) : null;

  return {
    goal,
    pledges,
    progressByPledge: overlay.progressByPledge,
    lines,
    submitted,
    anyEditable,
    loading,
    error,
    reload,
    submitPending: overlay.submitPending,
    pendingProgressIds: overlay.pendingProgressIds,
    localItems: overlay.items,
    savedAt,
  };
}
