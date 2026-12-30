import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiClient } from '@/services/apiClient';
import { canDeclareEvents } from '@/services/authApi';
import {
  EVENT_ERROR_CODES,
  type EventDoneRequest,
  type EventResponse,
  type EventScopesResponse,
  type EventStatsResponse,
  type EventTypeDto,
  type EventUpdateRequest,
  type MyEventsResponse,
  type Page,
} from '@/services/eventsApi';
import { readLegacyEventQueue, removeLegacyEventQueue } from '@/services/eventQueue';
import { isTransportFailure } from '@/services/offline/network';
import { registerDownloadTask } from '@/services/offline/orchestrator';
import {
  importRejected,
  registerOutboxHandler,
  toSendFailure,
  touchOutbox,
  type OutboxHandler,
  type OutboxItem,
  type OutboxOutcome,
  type RejectedItem,
  type SendFailure,
} from '@/services/offline/outbox';
import { isCacheResource, listOwnedResources, readOwned, removeOwned, writeOwned } from '@/services/offline/ownedStore';
import { registerOfflineAccountHooks } from '@/services/offline/session';
import { classifyItemError, offlineAccount, pinned, registerFailureNamespace, touchCacheIndex } from '@/services/offline/lotKit';
import {
  acceptEventLocal,
  bumpEventsSyncTick,
  eventsStore,
  getEventsLocal,
  loadEventsLocal,
  markEventLocalRejected,
  reconcileEventsWithOutbox,
  releaseEventsLocal,
  requeueUnsentEvents,
  summaryOfCreate,
  summaryOfValues,
  type LocalEventCreate,
} from '@/services/offline/eventsLocal';
import {
  EVENTS_DETAILS_INDEX,
  EVENTS_DETAILS_MAX,
  EVENTS_SCOPES,
  EVENTS_TYPES,
  eventDetailResource,
  memberStatsResource,
  mineResource,
} from '@/services/offline/eventsCache';
import { monthLocal } from '@/utils/events';
import i18n from '@/utils/i18n/i18n';

/**
 * D-HL-15..20 (JP 07/12, chantier « hors-ligne total », lot OFF-2, contrat 07_12_2026/04 §5) — ENREGISTREMENTS du
 * module Évènements auprès du socle (importé une fois par `components/OfflineSync`) :
 * <ul>
 *   <li>gestionnaire de file `events.create` (rang 100) / `events.op` (rang 110), un élément par envoi, jeton épinglé
 *       (§5.6) ;</li>
 *   <li>tâche de téléchargement `events.pack` (§5.7) : types, nœuds, « Mes actions » du mois, compteurs de l'année ;</li>
 *   <li>crochets de compte : magasin `events.local`, MIGRATION de l'ancienne file `shephr.eventQueue.v1` (lot E6) et
 *       de l'ancien catalogue sans rien perdre (§5.2), remise en file (RG-HL-42) ;</li>
 *   <li>espaces de traduction des refus (`events.errors.*`, `offline.events.errors.*`).</li>
 * </ul>
 * Aucun changement serveur (OFF-2) : l'idempotence des créations est celle de RG-EVT-07 (rejeu du `clientId` = 200).
 */

const BASE = '/api/church/events';

// Revue 07/12 : seuls les codes PROPRES aux Évènements (`EVENT_*`) entrent dans l'espace partagé — les génériques
// (`RESOURCE_NOT_FOUND`, `UNAUTHORIZED_ACCESS`, `INVALID_SCOPE`, `INVALID_PERIOD`) traduiraient sinon le refus d'un AUTRE
// lot (Member Care, CR, avancement) avec un texte d'Évènements. Ils tombent sur `offline.errors.*` (neutre) ; les écrans
// d'Évènements gardent leur libellé propre par `eventFailureReason` (utils/events).
registerFailureNamespace(
  'events.errors',
  EVENT_ERROR_CODES.filter((c) => c.startsWith('EVENT_')),
);
registerFailureNamespace('offline.events.errors', ['EVENT_ALREADY_DONE']);

// ─── Gestionnaire de file (§5.6) ──────────────────────────────────────────────────────────────

const ORDER = { 'events.create': 100, 'events.op': 110 } as const;

/** Écho d'un envoi accepté dans le cache du détail (et son index LRU). Ne lève jamais. */
async function writeEcho(ownerId: string, event: EventResponse | null | undefined): Promise<void> {
  if (!event?.id) return;
  const resource = eventDetailResource(event.id);
  if (!resource) return;
  try {
    await writeOwned(ownerId, resource, event);
    await touchCacheIndex(ownerId, EVENTS_DETAILS_INDEX, resource, EVENTS_DETAILS_MAX);
  } catch {
    // Le cache n'est qu'un confort : l'envoi, lui, est accepté.
  }
}

async function dropEcho(ownerId: string, eventId: string): Promise<void> {
  const resource = eventDetailResource(eventId);
  if (resource) await removeOwned(ownerId, resource).catch(() => undefined);
  await echoIntoLists(ownerId, null, eventId);
}

/**
 * Revue 07/12 (RG-HL-44) — écho d'un envoi accepté dans les LISTES en cache, avant le retrait de l'objet local : sans
 * lui, une déclaration acceptée pendant un bref passage de réseau quittait le bloc « en attente » sans apparaître dans
 * « Mes actions » (liste lue avant la déclaration), et l'utilisateur la redéclarait (doublon).
 * <ul>
 *   <li>`events.mine.*` (GET /events/me : TOUS mes évènements, quel que soit le mois — seul le compteur dépend du
 *       mois) : ligne remplacée par id, ou ajoutée en tête (tri `eventDate` décroissant) pour une création ;</li>
 *   <li>`events.list.*` (agenda filtré) : ligne remplacée par id seulement — le filtre n'est pas rejoué ici ;</li>
 *   <li>suppression (`event` null) : ligne retirée partout.</li>
 * </ul>
 * Les compteurs restent ceux du serveur (corrigés à la revalidation suivante). Ne lève jamais.
 */
async function echoIntoLists(ownerId: string, event: EventResponse | null, removedId?: string): Promise<void> {
  try {
    const id = event?.id ?? removedId;
    if (!id) return;
    for (const r of await listOwnedResources(ownerId)) {
      const isMine = r.startsWith('events.mine.');
      if (!isMine && !r.startsWith('events.list.')) continue;
      const env = await readOwned<MyEventsResponse | Page<EventResponse>>(ownerId, r);
      const page: Page<EventResponse> | undefined = isMine
        ? (env?.value as MyEventsResponse | undefined)?.events
        : (env?.value as Page<EventResponse> | undefined);
      if (!env || !page || !Array.isArray(page.content)) continue;
      const present = page.content.some((e) => e.id === id || (!!event && e.clientId === event.clientId));
      let content: EventResponse[];
      if (!event) {
        if (!present) continue;
        content = page.content.filter((e) => e.id !== id);
      } else if (present) {
        content = page.content.map((e) => (e.id === id || e.clientId === event.clientId ? event : e));
      } else if (isMine) {
        content = [event, ...page.content].sort((a, b) => b.eventDate.localeCompare(a.eventDate));
      } else {
        continue;
      }
      const nextPage = { ...page, content, numberOfElements: content.length };
      const value = isMine ? { ...(env.value as MyEventsResponse), events: nextPage } : nextPage;
      await writeOwned(ownerId, r, value);
    }
  } catch {
    // Cache seulement : la prochaine revalidation corrigera.
  }
}

const statusOf = (e: unknown): number | null => toSendFailure(e).status;
const codeOf = (e: unknown): string | null => toSendFailure(e).code;

/** Échec classé (D-HL-17) : `throw` relance l'erreur d'origine (le socle arrête le vidage), sinon une issue. */
function classified(clientId: string, e: unknown): OutboxOutcome {
  const { action, failure } = classifyItemError(e);
  if (action === 'throw') throw e;
  return { clientId, outcome: action, failure };
}

/** Champs « réalisé » comparés après un rejeu refusé (D-HL-20) : seuls ceux qui ont été ENVOYÉS. */
const DONE_FIELDS = ['participants', 'guests', 'conversions', 'restorations', 'baptisms', 'preacher', 'note'] as const;
type DoneField = (typeof DONE_FIELDS)[number];

const norm = (v: unknown): string | number | null => {
  if (v == null) return null;
  if (typeof v === 'string') return v.trim() === '' ? null : v.trim();
  return v as number;
};

function fieldLabel(f: DoneField): string {
  return i18n.t(`events.declare.${f}`);
}

async function sendCreate(item: OutboxItem, token: string): Promise<OutboxOutcome> {
  const local: LocalEventCreate | undefined = getEventsLocal().creates[item.clientId];
  if (!local) return { clientId: item.clientId, outcome: 'done' };
  const sentChangedAt = local.changedAt;
  try {
    // 201 (création) ou 200 (rejeu du même clientId, RG-EVT-07) : les deux sont un succès.
    const { data } = await apiClient.post<EventResponse>(BASE, local.request, pinned(token));
    await writeEcho(item.ownerId, data);
    if (data?.id) await echoIntoLists(item.ownerId, data);
    await acceptEventLocal(item.clientId, sentChangedAt, data?.id);
    bumpEventsSyncTick();
    return { clientId: item.clientId, outcome: 'done' };
  } catch (e) {
    const outcome = classified(item.clientId, e);
    if (outcome.outcome === 'reject') await markEventLocalRejected(item.clientId, outcome.failure!);
    return outcome;
  }
}

async function readBack(eventId: string, token: string): Promise<EventResponse | 'gone'> {
  try {
    const { data } = await apiClient.get<EventResponse>(`${BASE}/${eventId}`, pinned(token));
    return data;
  } catch (e) {
    if (statusOf(e) === 404) return 'gone';
    throw e;
  }
}

async function sendOp(item: OutboxItem, token: string): Promise<OutboxOutcome> {
  const op = getEventsLocal().ops[item.clientId];
  if (!op) return { clientId: item.clientId, outcome: 'done' };
  const sentChangedAt = op.changedAt;
  const id = op.eventId;
  const ownerId = item.ownerId;

  const success = async (echo: EventResponse | null, partial?: RejectedItem[]): Promise<OutboxOutcome> => {
    if (op.op === 'delete') await dropEcho(ownerId, id);
    else if (echo) {
      await writeEcho(ownerId, echo);
      await echoIntoLists(ownerId, echo);
    }
    await acceptEventLocal(item.clientId, sentChangedAt);
    bumpEventsSyncTick();
    return { clientId: item.clientId, outcome: 'done', ...(partial && partial.length ? { partial } : {}) };
  };
  const reject = async (failure: SendFailure): Promise<OutboxOutcome> => {
    await markEventLocalRejected(item.clientId, failure);
    return { clientId: item.clientId, outcome: 'reject', failure };
  };

  try {
    switch (op.op) {
      case 'update': {
        const { data } = await apiClient.patch<EventResponse>(`${BASE}/${id}`, op.body as EventUpdateRequest, pinned(token));
        return await success(data);
      }
      case 'done': {
        const { data } = await apiClient.post<EventResponse>(`${BASE}/${id}/done`, op.body as EventDoneRequest, pinned(token));
        return await success(data);
      }
      case 'cancel': {
        const { data } = await apiClient.post<EventResponse>(`${BASE}/${id}/cancel`, undefined, pinned(token));
        return await success(data);
      }
      case 'delete': {
        await apiClient.delete(`${BASE}/${id}`, pinned(token));
        return await success(null);
      }
    }
  } catch (e) {
    const status = statusOf(e);
    const code = codeOf(e);
    // D-HL-20 — codes qui valent succès, traités AVANT le classement standard.
    if (op.op === 'delete' && status === 404) return success(null);
    if (op.op === 'cancel' && status === 404) {
      await dropEcho(ownerId, id);
      return success(null);
    }
    if (op.op === 'update' && status === 404) {
      return reject({ ...toSendFailure(e), code: code ?? 'RESOURCE_NOT_FOUND' });
    }
    if ((op.op === 'done' || op.op === 'cancel') && code === 'EVENT_INVALID_TRANSITION') {
      // Transition rejouée : la relecture (jeton épinglé) tranche ; son propre échec suit le classement standard.
      let current: EventResponse | 'gone';
      try {
        current = await readBack(id, token);
      } catch (readError) {
        const outcome = classified(item.clientId, readError);
        if (outcome.outcome === 'reject') await markEventLocalRejected(item.clientId, outcome.failure!);
        return outcome;
      }
      if (current === 'gone') {
        if (op.op === 'cancel') {
          await dropEcho(ownerId, id);
          return success(null);
        }
        return reject({ status: 404, code: 'RESOURCE_NOT_FOUND', message: null });
      }
      if (op.op === 'cancel') {
        if (current.status === 'CANCELLED') return success(current);
        await writeEcho(ownerId, current);
        return reject(toSendFailure(e));
      }
      // op.op === 'done'
      if (current.status === 'DONE') {
        const body = (op.body ?? {}) as EventDoneRequest;
        const differing = DONE_FIELDS.filter(
          (f) => f in body && body[f] !== undefined && norm(body[f]) !== norm((current as EventResponse)[f]),
        );
        const partial: RejectedItem[] = differing.length
          ? [
              {
                id: `${item.clientId}:values`,
                clientId: item.clientId,
                kind: 'events.values',
                rejectedAt: new Date().toISOString(),
                failure: { status: 422, code: 'EVENT_ALREADY_DONE', message: null },
                summary: summaryOfValues(op.title),
                lines: differing.map((f) => ({ label: fieldLabel(f), code: 'EVENT_ALREADY_DONE' })),
              },
            ]
          : [];
        return success(current, partial);
      }
      await writeEcho(ownerId, current);
      return reject(toSendFailure(e));
    }
    const outcome = classified(item.clientId, e);
    if (outcome.outcome === 'reject') await markEventLocalRejected(item.clientId, outcome.failure!);
    return outcome;
  }
  return { clientId: item.clientId, outcome: 'done' };
}

export const eventsOutboxHandler: OutboxHandler = {
  kinds: ['events.create', 'events.op'],
  order: (kind) => (kind === 'events.create' || kind === 'events.op' ? ORDER[kind] : 199),
  maxBatch: 1,
  async send(items: OutboxItem[], token: string): Promise<OutboxOutcome[]> {
    const out: OutboxOutcome[] = [];
    for (const item of items) {
      // D-HL-30 (JP 07/12, avenant A3) : magasin pas (encore) chargé — ou disque illisible — pour ce compte : l'élément
      // attend (jamais `done` sur un objet « disparu » d'un magasin lu vide, RG-HL-51).
      if (!(await eventsStore.ensureLoaded(item.ownerId))) {
        out.push({ clientId: item.clientId, outcome: 'retry', failure: { status: null, code: null, message: null } });
        continue;
      }
      out.push(item.kind === 'events.create' ? await sendCreate(item, token) : await sendOp(item, token));
    }
    return out;
  },
};

registerOutboxHandler(eventsOutboxHandler);

// ─── Tâche de téléchargement `events.pack` (§5.7) ─────────────────────────────────────────────

/** Retire les ressources de CACHE `events.*` du compte (module coupé, compte non concerné). Ne lève pas. */
export async function dropEventsCaches(ownerId: string): Promise<void> {
  try {
    const names = await listOwnedResources(ownerId);
    for (const r of names) {
      if (r.startsWith('events.') && isCacheResource(r)) await removeOwned(ownerId, r);
    }
  } catch {
    // Rien à faire de plus.
  }
}

const isRightRefusal = (e: unknown) => statusOf(e) === 403 && codeOf(e) === 'MODULE_ACCESS_DENIED';

registerDownloadTask({
  id: 'events.pack',
  minIntervalMs: 6 * 3600_000,
  full: true,
  async run(ctx) {
    const account = await offlineAccount(ctx);
    // Profil ou modules pas encore connus (juste après la connexion) : le serveur tranche — un module coupé répond
    // 403 MODULE_ACCESS_DENIED et la ressource est retirée ci-dessous. Rien n'est retiré « à l'aveugle ».
    if (account && (!account.modules.includes('EVENTS') || !canDeclareEvents(account.me))) {
      await dropEventsCaches(ctx.ownerId);
      return;
    }
    const month = monthLocal();
    const year = month.slice(0, 4);
    const jobs: { resource: string; get: () => Promise<unknown> }[] = [
      { resource: EVENTS_TYPES, get: () => apiClient.get<EventTypeDto[]>(`${BASE}/types`, pinned(ctx.token)).then((r) => r.data) },
      {
        resource: EVENTS_SCOPES,
        get: () => apiClient.get<EventScopesResponse>(`${BASE}/me/scopes`, pinned(ctx.token)).then((r) => r.data),
      },
      {
        resource: mineResource(month),
        get: () =>
          apiClient
            .get<MyEventsResponse>(`${BASE}/me`, { ...pinned(ctx.token), params: { month, page: 0, size: 20 } })
            .then((r) => r.data),
      },
      {
        resource: memberStatsResource(year),
        get: () =>
          apiClient
            .get<EventStatsResponse>(`${BASE}/stats`, {
              ...pinned(ctx.token),
              params: { from: `${year}-01-01`, to: `${year}-12-31` },
            })
            .then((r) => r.data),
      },
    ];
    let lastError: unknown = null;
    for (const job of jobs) {
      try {
        const value = await job.get();
        await writeOwned(ctx.ownerId, job.resource, value);
      } catch (e) {
        if (isTransportFailure(e) || statusOf(e) === null) throw e;
        if (isRightRefusal(e) || statusOf(e) === 404) {
          await removeOwned(ctx.ownerId, job.resource);
          continue;
        }
        lastError = e;
      }
    }
    if (lastError) throw lastError;
  },
});

// ─── Migration (§5.2) et cycle de vie du compte ───────────────────────────────────────────────

/** Anciennes clés du catalogue (lot E6, `hooks/useEventCatalog`). */
const LEGACY_CATALOG_OWNER = 'shephr.eventCatalogOwner.v1';
const LEGACY_TYPES = 'shephr.eventTypes.v1';
const LEGACY_SCOPES = 'shephr.eventScopes.v1';

/**
 * Ancien catalogue : repris dans `events.types` / `events.scopes` s'il est celui du même compte et qu'aucune version
 * plus récente n'est déjà là (on peut donc déclarer hors ligne dès la mise à jour), puis supprimé — après écriture
 * réussie seulement (RG-HL-48).
 */
async function migrateLegacyCatalog(ownerId: string): Promise<void> {
  let owner: string | null = null;
  let rawTypes: string | null = null;
  let rawScopes: string | null = null;
  try {
    [owner, rawTypes, rawScopes] = await Promise.all([
      AsyncStorage.getItem(LEGACY_CATALOG_OWNER),
      AsyncStorage.getItem(LEGACY_TYPES),
      AsyncStorage.getItem(LEGACY_SCOPES),
    ]);
  } catch {
    return;
  }
  if (owner === null && rawTypes === null && rawScopes === null) return;
  let ok = true;
  const carry = async (raw: string | null, resource: string) => {
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as { ownerId?: unknown; value?: unknown } | null;
      if (parsed?.ownerId !== ownerId || parsed.value == null) return; // autre compte : jamais repris (D-HL-12)
      if (await readOwned(ownerId, resource)) return;
      if (!(await writeOwned(ownerId, resource, parsed.value))) ok = false;
    } catch {
      // Illisible : rien à reprendre.
    }
  };
  await carry(rawTypes, EVENTS_TYPES);
  await carry(rawScopes, EVENTS_SCOPES);
  if (!ok) return; // disque plein : les anciennes clés restent pour le prochain essai
  await AsyncStorage.multiRemove([LEGACY_CATALOG_OWNER, LEGACY_TYPES, LEGACY_SCOPES]).catch(() => undefined);
}

/**
 * §5.2 — l'ancienne file des déclarations (lot E6) passe dans la file générique, SANS RIEN PERDRE : chaque élément en
 * attente devient une création locale (même `clientId`, corps tel quel), chaque refus une création locale refusée et
 * une entrée de « Non synchronisé ». L'ancienne clé n'est supprimée qu'après écriture réussie du magasin (E3). Une
 * file d'un AUTRE compte n'est ni importée ni supprimée (JP 29/12, contrat 29_12_2026/02 §10.3 — avant : purgée, E2).
 * Rejouable sans dommage.
 */
async function migrateLegacyQueue(ownerId: string): Promise<void> {
  const legacy = await readLegacyEventQueue();
  if (!legacy) return;
  if (legacy.ownerId !== ownerId) return; // JP 29/12 (§10.3) : gardée pour son auteur, jamais importée ici
  const fromLegacy = (
    q: (typeof legacy.pending)[number],
    rejected: SendFailure | null,
  ): LocalEventCreate => {
    const at = q.queuedAt && !Number.isNaN(Date.parse(q.queuedAt)) ? q.queuedAt : new Date().toISOString();
    return {
      clientId: q.request.clientId,
      request: q.request,
      typeName: q.typeName,
      typeNameEn: q.typeNameEn ?? null,
      scopeName: q.scopeName ?? null,
      evangelism: q.evangelism === true,
      queuedAt: at,
      changedAt: at,
      acceptedChangedAt: null,
      serverId: null,
      rejected,
    };
  };
  const pending = legacy.pending.filter((q) => q?.request?.clientId).map((q) => fromLegacy(q, null));
  const refused = legacy.rejected
    .filter((q) => q?.request?.clientId)
    .map((q) =>
      fromLegacy(q, {
        status: q.failure?.status ?? null,
        // Un 400 de validation sans code se lit « Modification illisible par le serveur ».
        code: q.failure?.code ?? (q.failure?.validation ? 'INVALID_REQUEST' : null),
        message: q.failure?.message ?? null,
        details: null,
      }),
    );
  if (pending.length + refused.length === 0) {
    await removeLegacyEventQueue();
    return;
  }
  const written = await eventsStore.update((v) => {
    const creates = { ...v.creates };
    for (const c of [...pending, ...refused]) if (!creates[c.clientId]) creates[c.clientId] = c;
    return { ...v, creates };
  });
  if (!written) return; // E3 : disque plein, l'ancienne clé est gardée pour la prochaine prise de possession
  try {
    for (const c of pending) {
      await touchOutbox({ clientId: c.clientId, kind: 'events.create', summary: summaryOfCreate(c) });
    }
    const now = new Date().toISOString();
    await importRejected(
      refused.map((c) => ({
        id: c.clientId,
        clientId: c.clientId,
        kind: 'events.create' as const,
        rejectedAt: now,
        failure: c.rejected!,
        summary: summaryOfCreate(c),
      })),
    );
  } catch {
    return; // file indisponible : nouvel essai à la prochaine prise de possession (rejouable)
  }
  await removeLegacyEventQueue();
}

registerOfflineAccountHooks({
  async claim(ownerId) {
    await loadEventsLocal(ownerId);
    try {
      await migrateLegacyQueue(ownerId);
    } catch {
      // Gardée pour le prochain essai.
    }
    await migrateLegacyCatalog(ownerId);
    reconcileEventsWithOutbox(true);
    await requeueUnsentEvents();
  },
  release() {
    releaseEventsLocal();
  },
});
