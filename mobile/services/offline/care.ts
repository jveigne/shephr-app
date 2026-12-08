import { apiClient } from '@/services/apiClient';
import { isLeaderRole } from '@/services/authApi';
import type {
  MemberCareStatus,
  MemberCareUnit,
  MemberRecord,
  MemberRecordDetail,
} from '@/services/memberCareApi';
import {
  isCacheResource,
  listOwnedResources,
  readOwned,
  removeOwned,
  writeOwned,
} from '@/services/offline/ownedStore';
import { registerOutboxHandler, toSendFailure, type OutboxItem, type OutboxOutcome } from '@/services/offline/outbox';
import { registerDownloadTask } from '@/services/offline/orchestrator';
import { registerOfflineAccountHooks } from '@/services/offline/session';
import { isRightRefusal } from '@/services/offline/useOfflineResource';
import { classifyItemError, pinned } from '@/services/offline/lotKit';
import {
  acceptSent,
  findByClientId,
  markRejected,
  purgeOldRejected,
  requeueUnsent,
  taskAccount,
  watchDismissed,
} from '@/services/offline/careKit';
import {
  careStore,
  noteSummary,
  statusSummary,
  type LocalCareNote,
  type LocalCareStatus,
} from '@/services/offline/careLocal';

/**
 * D-HL-25 (JP 07/12, lot OFF-5, contrat 07_12_2026/04 §8.1) — ENREGISTREMENTS hors ligne de Member Care, chargés par
 * effet de bord depuis `components/OfflineSync` (avenant A1, §2.6) :
 * <ul>
 *   <li>gestionnaire de file `care.note` / `care.status` (rang 400, un élément par envoi, jeton épinglé) ;</li>
 *   <li>tâche de téléchargement `care.pack` (assemblées, statuts, fiches des 5 premières assemblées `canEdit`) ;</li>
 *   <li>crochets de compte (chargement du magasin `care.local`, remise en file RG-HL-42, oubli à la libération).</li>
 * </ul>
 * Axe de la CHAÎNE de supervision (jamais la géographie) : le serveur décide ; un 403 `HIERARCHIE_SUIVI` est un refus
 * (« Non envoyé ») pour la file, un verrou Caleb pour l'écran.
 */

const BASE = '/api/church/member-care';

// ─── Ressources de cache (§8.1) ───────────────────────────────────────────────────────────────

export const CARE_UNITS = 'care.units';
export const CARE_STATUSES = 'care.statuses';
export const CARE_OVERVIEW = 'care.overview';
export const CARE_RECORDS_INDEX = 'care.records-idx';
/** LRU des fiches détaillées gardées (§8.1). */
export const CARE_RECORDS_MAX = 80;

/** Les noms de ressource sont en minuscules (`ownedStore`) : un UUID du serveur l'est déjà, on s'en assure. */
export const careRecordsResource = (unitId: string) => `care.records.${unitId.toLowerCase()}`;
export const careRecordResource = (userId: string) => `care.record.${userId.toLowerCase()}`;

/** Fraîcheurs (`maxAgeMs`) des écrans. */
export const CARE_MAX_AGE = {
  units: 10 * 60_000,
  statuses: 6 * 3600_000,
  records: 10 * 60_000,
  record: 10 * 60_000,
  overview: 30 * 60_000,
} as const;

/** Écho d'une fiche acceptée : détail gardé (champ `record`) et ligne de la liste de son assemblée. */
async function writeEcho(ownerId: string, echo: MemberRecord): Promise<void> {
  const detailRes = careRecordResource(echo.userId);
  const detail = await readOwned<MemberRecordDetail>(ownerId, detailRes);
  if (detail?.value?.record) await writeOwned<MemberRecordDetail>(ownerId, detailRes, { ...detail.value, record: echo });
  const listRes = careRecordsResource(echo.unitId);
  const list = await readOwned<MemberRecord[]>(ownerId, listRes);
  if (Array.isArray(list?.value) && list.value.some((r) => r.userId === echo.userId)) {
    await writeOwned<MemberRecord[]>(
      ownerId,
      listRes,
      list.value.map((r) => (r.userId === echo.userId ? echo : r)),
    );
  }
}

// ─── Gestionnaire de file (§8.1) ──────────────────────────────────────────────────────────────

async function sendOne(item: OutboxItem, token: string): Promise<OutboxOutcome> {
  // Magasin pas (encore) chargé pour ce compte : l'élément attend, jamais d'abandon.
  // D-HL-30 (JP 07/12) : `ensureLoaded` retente une lecture du disque qui avait échoué (RG-HL-51).
  if (!(await careStore.ensureLoaded(item.ownerId))) {
    return { clientId: item.clientId, outcome: 'retry', failure: { status: null, code: null, message: null } };
  }
  const found = findByClientId(careStore.get().value, item.clientId);
  // Objet retiré entre-temps (« Retirer ») : rien à envoyer (RG-HL-43).
  if (!found) return { clientId: item.clientId, outcome: 'done' };
  const sentChangedAt = found.object.changedAt;
  try {
    let echo: MemberRecord;
    if (item.kind === 'care.note') {
      const o = found.object as LocalCareNote;
      const { data } = await apiClient.patch<MemberRecord>(`${BASE}/records/${o.userId}`, { note: o.note }, pinned(token));
      echo = data;
    } else {
      const o = found.object as LocalCareStatus;
      const { data } = await apiClient.patch<MemberRecord>(
        `${BASE}/records/${o.userId}/status`,
        { statusId: o.statusId, ...(o.note ? { note: o.note } : {}) },
        pinned(token),
      );
      echo = data;
    }
    if (echo && typeof echo.userId === 'string') await writeEcho(item.ownerId, echo);
    await acceptSent(careStore, item.clientId, sentChangedAt);
    return { clientId: item.clientId, outcome: 'done' };
  } catch (e) {
    // D-HL-17 : 404 (membre parti, devenu dirigeant), 403 UNAUTHORIZED_ACCESS / HIERARCHIE_SUIVI → refus ; transport,
    // 401, 403 sans code, 429, 502-504 → arrêt du vidage (rien n'est perdu).
    const { action, failure } = classifyItemError(e);
    if (action === 'throw') throw e;
    if (action === 'reject') await markRejected(careStore, item.clientId, failure);
    return { clientId: item.clientId, outcome: action, failure };
  }
}

registerOutboxHandler({
  kinds: ['care.note', 'care.status'],
  // §2.1 : même rang pour la note et le statut — ordre de saisie (C1).
  order: () => 400,
  maxBatch: 1,
  async send(items, token) {
    const out: OutboxOutcome[] = [];
    for (const item of items) out.push(await sendOne(item, token));
    return out;
  },
});

// ─── Tâche de téléchargement `care.pack` (§8.1) ───────────────────────────────────────────────

async function removeCareCaches(ownerId: string): Promise<void> {
  const names = await listOwnedResources(ownerId);
  await Promise.all(
    names.filter((n) => n.startsWith('care.') && isCacheResource(n)).map((n) => removeOwned(ownerId, n)),
  );
}

registerDownloadTask({
  id: 'care.pack',
  minIntervalMs: 6 * 3600_000,
  full: true,
  async run(ctx) {
    const account = await taskAccount(ctx, true);
    // RG-HL-46 : module coupé (RG-06) ou compte sans rôle de dirigeant → caches retirés, tâche réussie.
    if (!account.modules.includes('MEMBER_CARE') || !isLeaderRole(account.me)) {
      await removeCareCaches(ctx.ownerId);
      return;
    }
    const opts = pinned(ctx.token);
    let units: MemberCareUnit[];
    let statuses: MemberCareStatus[];
    try {
      [units, statuses] = await Promise.all([
        apiClient.get<MemberCareUnit[]>(`${BASE}/units`, opts).then((r) => r.data ?? []),
        apiClient.get<MemberCareStatus[]>(`${BASE}/statuses`, opts).then((r) => r.data ?? []),
      ]);
    } catch (e) {
      // RG-HL-46 : refus de DROIT (403 à code — module coupé entre deux profils) → caches retirés, tâche réussie ;
      // transport, 401, jeton refusé (403 sans code), 5xx → l'échec remonte (rien n'est effacé).
      const f = toSendFailure(e);
      if (f.status !== 403 || !f.code || !/^[A-Z][A-Z0-9_]*$/.test(f.code)) throw e;
      await removeCareCaches(ctx.ownerId);
      return;
    }
    await writeOwned(ctx.ownerId, CARE_UNITS, units);
    await writeOwned(ctx.ownerId, CARE_STATUSES, statuses);
    // ≤ 5 assemblées `canEdit`, dans l'ordre du serveur ; pas de fiches détaillées (≤ 7 requêtes).
    for (const unit of units.filter((u) => u.canEdit).slice(0, 5)) {
      try {
        const { data } = await apiClient.get<MemberRecord[]>(`${BASE}/records`, { ...opts, params: { unitId: unit.id } });
        await writeOwned(ctx.ownerId, careRecordsResource(unit.id), data ?? []);
      } catch (e) {
        // RG-HL-46 : 403 de droit (Caleb perdu) → cette ressource seulement ; le reste remonte.
        if (!isRightRefusal(e)) throw e;
        await removeOwned(ctx.ownerId, careRecordsResource(unit.id));
      }
    }
  },
});

// ─── Crochets de compte ───────────────────────────────────────────────────────────────────────

const reconcile = watchDismissed(careStore);

registerOfflineAccountHooks({
  async claim(ownerId) {
    await careStore.load(ownerId);
    await purgeOldRejected(careStore);
    reconcile(true);
    // RG-HL-42 : un objet ni accepté ni refusé absent de la file y retourne.
    await requeueUnsent(careStore, ({ collection, object }) =>
      collection === 'notes'
        ? { kind: 'care.note', summary: noteSummary(object as LocalCareNote) }
        : { kind: 'care.status', summary: statusSummary(object as LocalCareStatus) },
    );
  },
  release() {
    careStore.release();
  },
});
