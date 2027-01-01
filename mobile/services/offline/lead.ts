// Lot OFF-6 (lectures de pilotage) — fichier d'enregistrement du lot (contrat 07_12_2026/06 §5.5), importé une fois par
// `components/OfflineSync.tsx`. Propriété d'OFF-6 (développeur A).
import {
  canManageStructure,
  goalPerimeterNodes,
  hasGoalsAccess,
  isAttachedAccount,
  isLeaderRole,
  isMinistryWideGoals,
  isSubCoordinatorLeader,
  isTreasurerRole,
} from '@/services/authApi';
import { fetchLeaderHierarchy, fetchSupervisionOverview, fetchUnassignedUnits } from '@/services/leadersApi';
import { getPersonalEntitlements, hierarchyAccessDenied } from '@/services/entitlementsApi';
import {
  getAggregate,
  getGlobalSummary,
  getMyPerimeterAggregate,
  getMyUnits,
  getNations,
  type ActiveGoal,
  type AggregateLevelPath,
} from '@/services/goalsApi';
import { listCountries, listLocalities, listUnits, listZones } from '@/services/adminApi';
import { getMySummary } from '@/services/statsApi';
import { fetchCityParts, type CityParts } from '@/utils/cityFollowUp';
import { registerDownloadTask } from '@/services/offline/orchestrator';
import { listOwnedResources, readOwned, removeOwned, writeOwned } from '@/services/offline/ownedStore';
import { offlineAccount, pinned } from '@/services/offline/lotKit';
import { GOALS_ACTIVE_RESOURCE } from '@/services/offline/goalsLocal';
import {
  applyPersonalEntitlements,
  LEAD_AGE_LONG,
  LEAD_HIER_PERSONAL,
  LEAD_HIER_SUPERVISION,
  LEAD_HIER_TREE,
  LEAD_HOME_CITIES,
  LEAD_HOME_DONATIONS,
  LEAD_ORG_COUNTRIES,
  LEAD_ORG_LOCALITIES,
  LEAD_ORG_UNASSIGNED,
  LEAD_ORG_UNITS,
  LEAD_ORG_ZONES,
  leadGoalsAgg,
  leadGoalsGlobal,
  leadGoalsNations,
  leadGoalsPerimeter,
  leadGoalsUnits,
  markCalebLocked,
} from '@/services/offline/leadCache';

/**
 * D-HL-37 (JP 08/12, chantier « hors-ligne total », lot OFF-6, contrat 07_12_2026/06 §5.5) — tâche de téléchargement
 * `lead.pack` : PRÉCHARGEMENT BORNÉ des lectures de pilotage (≤ 17 requêtes par passage, toutes des listes ; aucune
 * statistique de période, aucun détail, aucune page de membres — gardés à l'ouverture, index LRU). Chaque requête n'est
 * faite que si l'écran correspondant est visible pour le compte (mêmes gardes que les menus). Jeton épinglé, écriture
 * sous `ctx.ownerId` seulement (RG-HL-45).
 *
 * <p>Issue par requête (modèle `goals.fetchInto`) : succès → écrite ; 403 à code / 404 / autre refus métier → ressource
 * retirée (et verrou Caleb si c'est un refus HIERARCHIE_SUIVI), la tâche continue ; pas de réponse, 401, 403 sans
 * code, 429, 5xx → la tâche LÈVE (l'orchestrateur arrête les suivantes, rien n'est effacé, passage retenté — cas L10).
 */

const LEAD_PACK_INTERVAL_MS = LEAD_AGE_LONG; // 6 h
/** Nœuds portés préchargés (régions, villes, nations, dans cet ordre). */
const MAX_PORTED_NODES = 3;

function statusOf(e: unknown): number | null {
  const s = (e as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof s === 'number' ? s : null;
}

function codeOf(e: unknown): string | null {
  const d = (e as { response?: { data?: { error?: unknown } } } | null)?.response?.data;
  return typeof d?.error === 'string' ? d.error : null;
}

/** Faut-il lever (panne à retenter) plutôt que retirer la ressource ? */
function mustThrow(e: unknown): boolean {
  const s = statusOf(e);
  return s === null || s === 401 || s === 429 || s >= 500 || (s === 403 && !codeOf(e));
}

async function fetchInto<T>(
  ownerId: string,
  resource: string,
  fetcher: () => Promise<T>,
  after?: (value: T) => Promise<void>,
): Promise<void> {
  try {
    const value = await fetcher();
    await writeOwned(ownerId, resource, value);
    if (after) await after(value);
  } catch (e) {
    if (mustThrow(e)) throw e;
    await removeOwned(ownerId, resource);
    if (hierarchyAccessDenied(e)) await markCalebLocked(ownerId);
  }
}

async function removeLeadResources(ownerId: string): Promise<void> {
  const names = await listOwnedResources(ownerId);
  for (const n of names) if (n.startsWith('lead.')) await removeOwned(ownerId, n);
}

registerDownloadTask({
  id: 'lead.pack',
  minIntervalMs: LEAD_PACK_INTERVAL_MS,
  full: true,
  async run(ctx) {
    const account = await offlineAccount(ctx);
    // RG-HL-50 : profil ou modules pas encore connus (juste après la connexion) → rien n'est retiré, la tâche lève
    // pour être retentée au passage suivant (comme `goals.mine`).
    if (!account) throw new Error('OFFLINE_ACCOUNT_UNKNOWN');
    const { me, modules } = account;
    const owner = ctx.ownerId;
    const attached = isAttachedAccount(me);
    const leader = isLeaderRole(me);
    if (!attached && !leader && !me.superAdmin) {
      await removeLeadResources(owner);
      return;
    }
    const cfg = pinned(ctx.token);

    // 1–3 : Hiérarchie (arbre, supervision, droits personnels — Caleb).
    if (leader) {
      await fetchInto(owner, LEAD_HIER_TREE, () => fetchLeaderHierarchy(cfg));
      await fetchInto(owner, LEAD_HIER_SUPERVISION, () => fetchSupervisionOverview(cfg));
      await fetchInto(owner, LEAD_HIER_PERSONAL, () => getPersonalEntitlements(cfg), (p) =>
        applyPersonalEntitlements(owner, p.codes),
      );
    }

    // 4–8 : agrégats des objectifs du dirigeant (année du But gardé par `goals.mine` ; absent → sautés).
    if (modules.includes('GOALS') && hasGoalsAccess(me)) {
      const goal = (await readOwned<ActiveGoal>(owner, GOALS_ACTIVE_RESOURCE))?.value ?? null;
      const year = typeof goal?.currentYear === 'number' ? goal.currentYear : null;
      if (year !== null) {
        await fetchInto(owner, leadGoalsPerimeter(year), () => getMyPerimeterAggregate(year, cfg));
        if (isMinistryWideGoals(me)) {
          // Ministère-large : totaux + nations à la place des nœuds portés (total inchangé ≤ 17).
          await fetchInto(owner, leadGoalsGlobal(year), () => getGlobalSummary(year, cfg));
          await fetchInto(owner, leadGoalsNations(year), () => getNations(year, cfg));
        } else {
          const { zoneIds, cityIds, countryIds } = goalPerimeterNodes(me);
          const nodes: [AggregateLevelPath, string][] = [
            ...zoneIds.map((id): [AggregateLevelPath, string] => ['zones', id]),
            ...cityIds.map((id): [AggregateLevelPath, string] => ['cities', id]),
            ...countryIds.map((id): [AggregateLevelPath, string] => ['countries', id]),
          ].slice(0, MAX_PORTED_NODES);
          for (const [level, id] of nodes) {
            await fetchInto(owner, leadGoalsAgg(level, id, year), () => getAggregate(level, id, year, cfg));
          }
        }
        if (isSubCoordinatorLeader(me)) {
          await fetchInto(owner, leadGoalsUnits(year), () => getMyUnits(year, cfg));
        }
      }
    }

    // 9–11 : villes du « Suivi de la ville » (tuile d'accueil, liste de `study/city`).
    if (attached) {
      const previous = (await readOwned<CityParts>(owner, LEAD_HOME_CITIES))?.value ?? null;
      const { parts, answered, failure } = await fetchCityParts(modules.includes('ASSEMBLY'), previous, cfg);
      // Écrite seulement si au moins une liste a répondu (ou si toutes ont été refusées par le serveur) ; une liste en
      // panne garde sa partie (cas L12). La panne est relevée APRÈS l'écriture : le passage est retenté.
      if (answered || !failure) await writeOwned(owner, LEAD_HOME_CITIES, parts);
      if (failure) throw failure;
    }

    // 12–16 : structure (listes de choix, « dirigeant requis »).
    const structure = canManageStructure(me);
    if (leader || structure) {
      await fetchInto(owner, LEAD_ORG_COUNTRIES, () => listCountries(cfg));
      await fetchInto(owner, LEAD_ORG_ZONES, () => listZones(undefined, cfg));
      await fetchInto(owner, LEAD_ORG_LOCALITIES, () => listLocalities({}, cfg));
      await fetchInto(owner, LEAD_ORG_UNITS, () => listUnits({}, cfg));
    }
    if (structure) {
      await fetchInto(owner, LEAD_ORG_UNASSIGNED, () => fetchUnassignedUnits(cfg));
    }

    // 17 : résumé de MES dons, pour l'accueil (RG-RHO-09).
    if (modules.includes('DONATIONS') && (attached || isTreasurerRole(me))) {
      await fetchInto(owner, LEAD_HOME_DONATIONS, () => getMySummary(cfg));
      // JP 30/12 : ancien résumé, qui portait pour un trésorier le total de tout son périmètre.
      await removeOwned(owner, 'lead.home.donations');
    }
  },
});
