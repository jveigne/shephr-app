import {
  getRoster,
  getUnitProgress,
  getMeeting,
  listAssemblyGuests,
  listAssemblyUnits,
  listMeetings,
  listTeachingModules,
  type AssemblyUnit,
  type MeetingSummary,
} from '@/services/assemblyApi';
import { isLeaderRole } from '@/services/authApi';
import { registerDownloadTask, type DownloadTask } from '@/services/offline/orchestrator';
import { removeOwned, writeOwned } from '@/services/offline/ownedStore';
import { isTransportFailure } from '@/services/offline/network';
import { offlineAccount, pinned } from '@/services/offline/lotKit';
import { lowDiskNoPreload } from '@/services/offline/storageBudget';
import {
  RES_MODULES,
  RES_UNITS,
  removeAssemblyCaches,
  resGuests,
  resMeeting,
  resMeetings,
  resProgress,
  resRoster,
  touchMeetingDetail,
} from '@/services/offline/assemblyCache';

/**
 * D-HL-11 / RG-HL-46 (JP 07/12, lot OFF-3, contrat 07_12_2026/04 §6.3) — TÂCHE DE TÉLÉCHARGEMENT `assembly.pack`
 * (au plus toutes les 6 h, forcée à la connexion et sur « Mettre à jour maintenant », `full: true`).
 *
 * <p>Sans le module `ASSEMBLY` (RG-06) ou sans rôle de dirigeant (`isLeaderRole`) : les caches `assembly.*` sont
 * retirés et la tâche RÉUSSIT. Sinon : assemblées, modules d'enseignement, puis pour chaque assemblée où l'on écrit
 * (toutes) et d'autres jusqu'à 5 : effectif, personnes sans l'application, réunions de l'année, avancement ; puis le
 * détail des 5 réunions les plus récentes de la première — 4 requêtes par assemblée, jeton ÉPINGLÉ, écriture sous
 * `ctx.ownerId` seulement.
 *
 * <p>Par ressource : 403 de DROIT (Caleb échu…) ou 404 → ressource retirée, la tâche continue ; échec de transport,
 * 401, 429, 502 / 503 / 504 → la tâche LÈVE (le socle arrête les suivantes) ; autre échec (500…) → donnée gardée,
 * la tâche continue.
 */

/** Au moins 5 assemblées gardées ; TOUTES celles où l'on écrit, quel qu'en soit le nombre (JP 29/12, §10.4). */
const MAX_UNITS = 5;
const MAX_DETAILS = 5;

function statusOf(e: unknown): number | null {
  const s = (e as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof s === 'number' ? s : null;
}

function codeOf(e: unknown): string | null {
  const d = (e as { response?: { data?: { error?: unknown } } } | null)?.response?.data;
  return typeof d?.error === 'string' ? d.error : null;
}

/**
 * 403 `MODULE_ACCESS_DENIED` (droit Caleb échu, module coupé) — même règle que `useOfflineResource.isRightRefusal`,
 * recopiée ici pour ne pas importer un hook (et `AuthContext`) dans une tâche de fond.
 */
function isRightRefusal(e: unknown): boolean {
  const res = (e as { response?: { status?: number; data?: { error?: unknown } } } | null)?.response;
  return res?.status === 403 && res.data?.error === 'MODULE_ACCESS_DENIED';
}

/** Lit puis écrit une ressource ; null si elle a été retirée ou gardée telle quelle (voir l'en-tête). */
async function fetchInto<T>(ownerId: string, resource: string, fetcher: () => Promise<T>): Promise<T | null> {
  try {
    const value = await fetcher();
    await writeOwned(ownerId, resource, value);
    return value;
  } catch (e) {
    const status = statusOf(e);
    if (isRightRefusal(e) || status === 404) {
      await removeOwned(ownerId, resource);
      return null;
    }
    if (isTransportFailure(e) || status === null || [401, 429, 502, 503, 504].includes(status)) throw e;
    // D-HL-17 (revue 07/12) : 403 SANS code d'API = jeton refusé par le serveur → la tâche lève, comme un 401.
    if (status === 403 && !/^[A-Z][A-Z0-9_]*$/.test(codeOf(e) ?? '')) throw e;
    return null;
  }
}

/**
 * Assemblées retenues : celles où l'on écrit (la gratuite d'abord), puis les autres jusqu'à {@link MAX_UNITS}, dans
 * l'ordre du serveur. JP 29/12 (contrat 29_12_2026/02 §10.4) : offres coupées, `free` vaut vrai partout — c'est
 * `canWrite` qui décide, et une assemblée dirigée n'est jamais laissée de côté (CR à saisir hors ligne).
 */
export function packUnits(units: AssemblyUnit[]): AssemblyUnit[] {
  const rank = (u: AssemblyUnit) => (u.canWrite ? 0 : 2) + ((u.free ?? true) ? 0 : 1);
  const written = units.filter((u) => u.canWrite).length;
  return [...units].sort((a, b) => rank(a) - rank(b)).slice(0, Math.max(MAX_UNITS, written));
}

export const assemblyPackTask: DownloadTask = {
  id: 'assembly.pack',
  minIntervalMs: 6 * 3_600_000,
  full: true,
  async run(ctx) {
    const { ownerId, token } = ctx;
    const account = await offlineAccount(ctx);
    // Contrat 04 §14.0 n°1 : profil / modules pas encore connus (juste après la connexion) → rien n'est retiré ; la
    // tâche lève pour être retentée (sinon elle ne repasserait qu'au bout de 6 h).
    if (!account) throw new Error('ASSEMBLY_PACK_ACCOUNT_UNKNOWN');
    if (!account.modules.includes('ASSEMBLY') || !isLeaderRole(account.me)) {
      await removeAssemblyCaches(ownerId);
      return;
    }
    const cfg = pinned(token);
    const units = await fetchInto(ownerId, RES_UNITS, () => listAssemblyUnits(cfg));
    await fetchInto(ownerId, RES_MODULES, () => listTeachingModules(cfg));
    if (!units) return;

    const year = new Date().getFullYear();
    const chosen = packUnits(units);
    let freeMeetings: MeetingSummary[] | null = null;
    for (const u of chosen) {
      await fetchInto(ownerId, resRoster(u.id), () => getRoster(u.id, cfg));
      await fetchInto(ownerId, resGuests(u.id), () => listAssemblyGuests(u.id, false, cfg));
      const meetings = await fetchInto(ownerId, resMeetings(u.id, year), () => listMeetings(u.id, year, cfg));
      await fetchInto(ownerId, resProgress(u.id), () => getUnitProgress(u.id, cfg));
      if (freeMeetings === null && (u.free ?? true) && meetings) freeMeetings = meetings;
    }

    // D-HL-34 (JP 08/12, OFF-6 étape F) : le détail des CR est du CONFORT (index LRU `assembly.meetings-idx`) — sous
    // 500 Mo libres il n'est plus préchargé (sinon téléchargé puis évincé à chaque passage) ; un CR ouvert à la main
    // reste gardé. Les listes ci-dessus (essentiel) ne changent pas.
    if (lowDiskNoPreload()) return;
    const recent = [...(freeMeetings ?? [])]
      .sort((a, b) => b.meetingDate.localeCompare(a.meetingDate))
      .slice(0, MAX_DETAILS);
    for (const m of recent) {
      const detail = await fetchInto(ownerId, resMeeting(m.id), () => getMeeting(m.id, cfg));
      if (detail) await touchMeetingDetail(ownerId, m.id);
    }
  },
};

registerDownloadTask(assemblyPackTask);
