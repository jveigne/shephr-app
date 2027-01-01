import { keptUntilRemoved } from '@/utils/closedOnDate';
import { useSyncExternalStore } from 'react';
import {
  dismissRejected,
  getOutboxSnapshot,
  removeFromOutbox,
  subscribeOutbox,
  touchOutbox,
  type OutboxSummary,
  type SendFailure,
} from '@/services/offline/outbox';
import { createLocalStore } from '@/services/offline/lotKit';
import type { EventCreateRequest, EventDoneRequest, EventUpdateRequest, OrgLevel } from '@/services/eventsApi';
import { fmtDate, parseLocalDate } from '@/utils/format';
import i18n from '@/utils/i18n/i18n';

/**
 * D-HL-16 / D-HL-19 (JP 07/12, chantier « hors-ligne total », lot OFF-2, contrat 07_12_2026/04 §5.3) — MAGASIN LOCAL
 * des Évènements (ressource d'écriture `events.local` de l'`ownedStore`, rangée par compte).
 *
 * <p>Toute écriture du module y est d'abord enregistrée, PUIS mise en file (`touchOutbox`) : l'écran rend la main
 * aussitôt, l'envoi part dans la seconde quand il y a du réseau (RG-HL-41). Le gestionnaire de file
 * (`services/offline/events.ts`) construit chaque corps au moment de l'envoi depuis ce magasin (RG-HL-43).
 * <ul>
 *   <li>`creates` : déclarations (DONE) et programmations (PLANNED), clé = `request.clientId` (RG-EVT-07) ; le corps
 *       est IMMUABLE une fois en file (D-HL-19 : ni modification, ni clôture, ni suppression avant acceptation ;
 *       seul « Retirer » d'une création jamais tentée) ;</li>
 *   <li>`ops` : gestes sur un évènement DÉJÀ CONNU du serveur (modifier, marquer réalisé, annuler, supprimer), clé =
 *       `clientId` de l'opération, envoyés dans l'ordre de saisie (rang 110).</li>
 * </ul>
 * Un objet accepté est retiré (son écho est écrit dans `events.detail.{id}`) ; un objet refusé reste, avec sa raison,
 * jusqu'à « Retirer » (écran du module ou « Non synchronisé ») ou 30 jours (D-HL-18, Q12).
 */

export interface LocalEventCreate {
  /** = request.clientId (RG-EVT-07). */
  clientId: string;
  /** IMMUABLE une fois en file (D-HL-19). */
  request: EventCreateRequest;
  typeName: string;
  typeNameEn: string | null;
  scopeName: string | null;
  /** Niveau du nœud affiché, même quand la requête s'en remet au défaut du serveur (JP 30/12). */
  scopeLevel?: OrgLevel;
  evangelism: boolean;
  queuedAt: string;
  changedAt: string;
  acceptedChangedAt: string | null;
  /** Posé à l'acceptation. */
  serverId: string | null;
  rejected: SendFailure | null;
}

export type EventOpKind = 'update' | 'done' | 'cancel' | 'delete';

export interface LocalEventOp {
  /** UUID de l'opération (newEventClientId). */
  clientId: string;
  /** Id SERVEUR (jamais un l-…). */
  eventId: string;
  op: EventOpKind;
  /** null pour cancel / delete. */
  body: EventUpdateRequest | EventDoneRequest | null;
  /** Libellé figé pour les résumés. */
  title: string;
  queuedAt: string;
  changedAt: string;
  acceptedChangedAt: string | null;
  rejected: SendFailure | null;
}

export interface EventsLocal {
  creates: Record<string, LocalEventCreate>;
  ops: Record<string, LocalEventOp>;
}

const RESOURCE = 'events.local';
const PURGE_AFTER_MS = 30 * 24 * 3600_000;

const empty = (): EventsLocal => ({ creates: {}, ops: {} });

function isEventsLocal(v: unknown): v is EventsLocal {
  const o = v as Partial<EventsLocal> | null;
  return !!o && typeof o === 'object' && !!o.creates && typeof o.creates === 'object' && !!o.ops && typeof o.ops === 'object';
}

export const eventsStore = createLocalStore<EventsLocal>(RESOURCE, empty, isEventsLocal);

/** Horodatage strictement postérieur à `previous` (deux changements dans la même milliseconde restent distincts). */
function nextStamp(previous: string | null): string {
  let t = Date.now();
  const prev = previous ? Date.parse(previous) : NaN;
  if (!Number.isNaN(prev) && t <= prev) t = prev + 1;
  return new Date(t).toISOString();
}

// ─── Tic de synchronisation (remplace `queue.syncedCount`) ────────────────────────────────────

let syncTick = 0;
const tickListeners = new Set<() => void>();

/** Appelé par le gestionnaire après chaque envoi accepté : les listes se rechargent. */
export function bumpEventsSyncTick(): void {
  syncTick += 1;
  tickListeners.forEach((l) => l());
}

function subscribeTick(listener: () => void) {
  tickListeners.add(listener);
  return () => {
    tickListeners.delete(listener);
  };
}

/** Compteur incrémenté à chaque envoi accepté (« Mes actions », vue du membre, agenda). */
export function useEventsSyncTick(): number {
  return useSyncExternalStore(subscribeTick, () => syncTick, () => syncTick);
}

// ─── Résumés (RG-HL-49, §5.5) ─────────────────────────────────────────────────────────────────

const isEnglish = () => (i18n.language ?? '').toLowerCase().startsWith('en');

function displayDay(day: string): string {
  try {
    return fmtDate(parseLocalDate(day));
  } catch {
    return day;
  }
}

export function createLabel(c: Pick<LocalEventCreate, 'request' | 'typeName' | 'typeNameEn'>): string {
  return c.request.customLabel || (isEnglish() && c.typeNameEn) || c.typeName;
}

export function summaryOfCreate(c: LocalEventCreate): OutboxSummary {
  return {
    titleKey: c.request.status === 'PLANNED' ? 'offline.events.kinds.plan' : 'offline.events.kinds.declare',
    params: { type: createLabel(c), date: displayDay(c.request.eventDate) },
  };
}

export function summaryOfOp(op: Pick<LocalEventOp, 'op' | 'title'>): OutboxSummary {
  return { titleKey: `offline.events.kinds.${op.op}`, params: { title: op.title } };
}

export function summaryOfValues(title: string): OutboxSummary {
  return { titleKey: 'offline.events.kinds.values', params: { title } };
}

/**
 * RG-HL-41 — un échec de mise en file (pas de compte réclamé, disque plein) n'est jamais propagé à l'écran :
 * `events.local` fait foi et {@link requeueUnsentEvents} remet en file à la prochaine prise de possession.
 */
async function safeTouch(input: Parameters<typeof touchOutbox>[0]): Promise<void> {
  try {
    await touchOutbox(input);
  } catch {
    // Rattrapé par requeueUnsentEvents.
  }
}

// ─── Lecture ──────────────────────────────────────────────────────────────────────────────────

export function getEventsLocal(): EventsLocal {
  return eventsStore.get().value;
}

/** Le magasin du compte `userId`, à jour en direct ; vide pour un autre compte (rien d'un compte précédent). */
export function useEventsLocal(userId: string | null | undefined): EventsLocal {
  const s = eventsStore.use();
  if (!userId || s.ownerId !== userId) return EMPTY;
  return s.value;
}
const EMPTY: EventsLocal = empty();

/** Opérations d'un évènement, dans l'ordre de saisie. */
export function opsForEvent(local: EventsLocal, eventId: string): LocalEventOp[] {
  return Object.values(local.ops)
    .filter((o) => o.eventId === eventId)
    .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.changedAt.localeCompare(b.changedAt));
}

/** Créations, plus récentes en haut. */
export function sortedCreates(local: EventsLocal): LocalEventCreate[] {
  return Object.values(local.creates).sort((a, b) => b.queuedAt.localeCompare(a.queuedAt));
}

// ─── Écritures (écrans) ───────────────────────────────────────────────────────────────────────

/**
 * D-HL-16 — déclarer (DONE) ou programmer (PLANNED) : magasin local, puis file (`events.create`). `false` si l'objet
 * n'a pu être gardé nulle part (pas de compte chargé) — l'écran le dit, la saisie reste à l'écran.
 */
export async function queueEventCreate(input: {
  request: EventCreateRequest;
  typeName: string;
  typeNameEn: string | null;
  scopeName: string | null;
  scopeLevel?: OrgLevel;
  evangelism: boolean;
}): Promise<boolean> {
  if (!eventsStore.get().ownerId) return false;
  const clientId = input.request.clientId;
  let created: LocalEventCreate | null = null;
  // D-HL-31 (JP 07/12) : disque plein → rien en mémoire ni en file, l'écran garde la saisie (RG-HL-52).
  const kept = await eventsStore.commit((v) => {
    if (v.creates[clientId]) {
      created = v.creates[clientId];
      return v;
    }
    const now = nextStamp(null);
    created = {
      clientId,
      request: input.request,
      typeName: input.typeName,
      typeNameEn: input.typeNameEn,
      scopeName: input.scopeName,
      scopeLevel: input.scopeLevel,
      evangelism: input.evangelism,
      queuedAt: now,
      changedAt: now,
      acceptedChangedAt: null,
      serverId: null,
      rejected: null,
    };
    return { ...v, creates: { ...v.creates, [clientId]: created } };
  });
  const c = created as LocalEventCreate | null;
  if (!kept || !c) return false;
  await safeTouch({ clientId: c.clientId, kind: 'events.create', summary: summaryOfCreate(c) });
  return true;
}

/**
 * D-HL-19 — geste sur un évènement CONNU du serveur. Coalescence (§5.3) : une modification dont la DERNIÈRE opération
 * en attente du même évènement est une modification non encore acceptée réutilise cet objet (nouveau corps,
 * `changedAt` neuf) ; une suppression retire d'abord les opérations jamais tentées du même évènement.
 */
export async function queueEventOp(input: {
  clientId: string;
  eventId: string;
  op: EventOpKind;
  body: EventUpdateRequest | EventDoneRequest | null;
  title: string;
}): Promise<boolean> {
  if (!eventsStore.get().ownerId) return false;

  let queued: LocalEventOp | null = null;
  // D-HL-31 (JP 07/12) : disque plein → rien en mémoire ni en file, l'écran garde la saisie (RG-HL-52).
  const kept = await eventsStore.commit((v) => {
    const mine = opsForEvent(v, input.eventId).filter((o) => !o.rejected);
    const last = mine[mine.length - 1];
    if (input.op === 'update' && last && last.op === 'update' && last.acceptedChangedAt === null) {
      queued = { ...last, body: input.body, title: input.title, changedAt: nextStamp(last.changedAt) };
    } else {
      const now = nextStamp(null);
      queued = {
        clientId: input.clientId,
        eventId: input.eventId,
        op: input.op,
        body: input.body,
        title: input.title,
        queuedAt: now,
        changedAt: now,
        acceptedChangedAt: null,
        rejected: null,
      };
    }
    return { ...v, ops: { ...v.ops, [queued.clientId]: queued } };
  });
  const o = queued as LocalEventOp | null;
  if (!kept || !o) return false;
  if (input.op === 'delete') {
    // Les opérations jamais tentées deviennent sans objet ; celles déjà tentées partent avant (ordre de saisie).
    // D-HL-31 (JP 07/12) : retirées APRÈS l'enregistrement de la suppression — un disque plein ne fait rien perdre.
    for (const prev of opsForEvent(getEventsLocal(), input.eventId)) {
      if (prev.rejected || prev.clientId === o.clientId) continue;
      if (await removeFromOutbox(prev.clientId)) {
        await eventsStore.update((v) => {
          if (!v.ops[prev.clientId]) return v;
          const ops = { ...v.ops };
          delete ops[prev.clientId];
          return { ...v, ops };
        });
      }
    }
  }
  await safeTouch({ clientId: o.clientId, kind: 'events.op', summary: summaryOfOp(o) });
  return true;
}

/**
 * RG-HL-44 « Renvoyer » : même `clientId`, refus levé, `changedAt` neuf, remise en file. `eventDate` (AAAA-MM-JJ,
 * JP 29/12, contrat 29_12_2026/02 §10.2) : « Modifier la date » d'une déclaration refusée — jamais enregistrée par le
 * serveur, elle repart sous le même `clientId`.
 */
export async function resendEventLocal(clientId: string, eventDate?: string): Promise<void> {
  // Ce refus n'est plus « vu » : son retrait de la file ne doit pas supprimer l'objet (reconcile).
  seenRejected.delete(clientId);
  await dismissRejected(clientId).catch(() => undefined);
  let touched: { clientId: string; kind: 'events.create' | 'events.op'; summary: OutboxSummary } | null = null;
  await eventsStore.update((v) => {
    const c = v.creates[clientId];
    if (c) {
      const request = eventDate
        ? { ...c.request, eventDate, ...(c.request.endDate && c.request.endDate < eventDate ? { endDate: eventDate } : {}) }
        : c.request;
      const next = { ...c, request, rejected: null, changedAt: nextStamp(c.changedAt) };
      touched = { clientId, kind: 'events.create', summary: summaryOfCreate(next) };
      return { ...v, creates: { ...v.creates, [clientId]: next } };
    }
    const o = v.ops[clientId];
    if (o) {
      const next = { ...o, rejected: null, changedAt: nextStamp(o.changedAt) };
      touched = { clientId, kind: 'events.op', summary: summaryOfOp(next) };
      return { ...v, ops: { ...v.ops, [clientId]: next } };
    }
    return v;
  });
  if (touched) await safeTouch(touched);
}

/**
 * « Retirer » : un objet refusé est supprimé (et son refus retiré de « Non synchronisé ») ; un objet en attente ne
 * l'est que s'il n'a JAMAIS été tenté (`removeFromOutbox` vrai) — sinon `notYetSent` (E11).
 */
export async function removeEventLocal(clientId: string): Promise<'removed' | 'notYetSent'> {
  const v = getEventsLocal();
  const obj = v.creates[clientId] ?? v.ops[clientId];
  if (!obj) return 'removed';
  if (!obj.rejected) {
    // Déjà tenté (essai noté, même sans réponse) : le serveur l'a peut-être enregistré — le retirer d'ici laisserait
    // un évènement que l'auteur croit abandonné (E11).
    const item = getOutboxSnapshot().pending.find((p) => p.clientId === clientId);
    if (item && (item.attempts > 0 || item.lastFailure !== null)) return 'notYetSent';
    const ok = await removeFromOutbox(clientId);
    if (!ok) return 'notYetSent';
  } else {
    seenRejected.delete(clientId);
    await dismissRejected(clientId).catch(() => undefined);
  }
  await deleteLocal(clientId);
  return 'removed';
}

async function deleteLocal(clientId: string): Promise<void> {
  await eventsStore.update((v) => {
    if (!v.creates[clientId] && !v.ops[clientId]) return v;
    const creates = { ...v.creates };
    const ops = { ...v.ops };
    delete creates[clientId];
    delete ops[clientId];
    return { creates, ops };
  });
}

// ─── Issues d'envoi (gestionnaire) ────────────────────────────────────────────────────────────

/**
 * Accepté : l'objet est retiré (RG-HL-44, son écho est déjà écrit dans les caches) — sauf s'il a changé pendant
 * l'envoi (« Renvoyer » pendant le vol) : il garde alors `acceptedChangedAt` et repart (socle).
 */
export async function acceptEventLocal(clientId: string, sentChangedAt: string, serverId?: string): Promise<void> {
  await eventsStore.update((v) => {
    const c = v.creates[clientId];
    const o = v.ops[clientId];
    const obj = c ?? o;
    if (!obj) return v;
    if (obj.changedAt === sentChangedAt) {
      const creates = { ...v.creates };
      const ops = { ...v.ops };
      delete creates[clientId];
      delete ops[clientId];
      return { creates, ops };
    }
    if (c) {
      return {
        ...v,
        creates: { ...v.creates, [clientId]: { ...c, acceptedChangedAt: sentChangedAt, serverId: serverId ?? c.serverId } },
      };
    }
    return { ...v, ops: { ...v.ops, [clientId]: { ...o!, acceptedChangedAt: sentChangedAt } } };
  });
}

/** Refusé : l'objet reste, avec sa raison (D-HL-18). */
export async function markEventLocalRejected(clientId: string, failure: SendFailure): Promise<void> {
  await eventsStore.update((v) => {
    const c = v.creates[clientId];
    if (c) return { ...v, creates: { ...v.creates, [clientId]: { ...c, rejected: failure } } };
    const o = v.ops[clientId];
    if (o) return { ...v, ops: { ...v.ops, [clientId]: { ...o, rejected: failure } } };
    return v;
  });
}

// ─── Réconciliation avec « Non synchronisé » (RG-HL-44) ───────────────────────────────────────

/** Refus effectivement vus dans la file : seul leur RETRAIT (et non un instant avant l'ajout) déclenche le ménage. */
const seenRejected = new Set<string>();

/**
 * Un refus retiré depuis « Synchronisation » supprime l'objet local ; un refus posé par la file elle-même (objet
 * non marqué) est reporté sur l'objet.
 */
export function reconcileEventsWithOutbox(atLoad: boolean): void {
  const outbox = getOutboxSnapshot();
  const { ownerId, value } = eventsStore.get();
  if (!ownerId || outbox.ownerId !== ownerId) return;
  const inRejected = new Map(outbox.rejected.map((r) => [r.id, r]));
  const inPending = new Set(outbox.pending.map((p) => p.clientId));
  const dismissed: string[] = [];
  for (const o of [...Object.values(value.creates), ...Object.values(value.ops)]) {
    if (!o.rejected) {
      const r = inRejected.get(o.clientId);
      if (r && !inPending.has(o.clientId)) void markEventLocalRejected(o.clientId, r.failure);
      continue;
    }
    if (inRejected.has(o.clientId)) {
      seenRejected.add(o.clientId);
    } else if ((seenRejected.has(o.clientId) || atLoad) && !inPending.has(o.clientId)) {
      dismissed.push(o.clientId);
    }
  }
  dismissed.forEach((id) => {
    seenRejected.delete(id);
    void deleteLocal(id);
  });
}

subscribeOutbox(() => reconcileEventsWithOutbox(false));

// ─── Cycle de vie du compte ───────────────────────────────────────────────────────────────────

/** Charge le magasin du compte et purge les refus de plus de 30 jours (Q12). */
export async function loadEventsLocal(ownerId: string): Promise<void> {
  seenRejected.clear();
  await eventsStore.load(ownerId);
  const now = Date.now();
  const old = (o: { rejected: SendFailure | null; changedAt: string }) =>
    !!o.rejected && !keptUntilRemoved(o.rejected) && now - Date.parse(o.changedAt) > PURGE_AFTER_MS;
  const v = getEventsLocal();
  if (Object.values(v.creates).some(old) || Object.values(v.ops).some(old)) {
    await eventsStore.update((cur) => ({
      creates: Object.fromEntries(Object.entries(cur.creates).filter(([, c]) => !old(c))),
      ops: Object.fromEntries(Object.entries(cur.ops).filter(([, o]) => !old(o))),
    }));
  }
}

export function releaseEventsLocal(): void {
  seenRejected.clear();
  eventsStore.release();
}

/**
 * RG-HL-42 — remise en file, à la prise de possession, de tout objet ni accepté ni refusé absent de la file
 * (écriture de la file manquée : téléphone éteint, déconnexion, disque plein). Rejeu idempotent (RG-EVT-07).
 */
export async function requeueUnsentEvents(): Promise<void> {
  const outbox = getOutboxSnapshot();
  const { ownerId, value } = eventsStore.get();
  if (!ownerId || outbox.ownerId !== ownerId) return;
  const queued = new Set(outbox.pending.map((p) => p.clientId));
  for (const c of Object.values(value.creates)) {
    if (queued.has(c.clientId) || c.rejected || c.acceptedChangedAt === c.changedAt) continue;
    await safeTouch({ clientId: c.clientId, kind: 'events.create', summary: summaryOfCreate(c) });
  }
  for (const o of Object.values(value.ops).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt))) {
    if (queued.has(o.clientId) || o.rejected || o.acceptedChangedAt === o.changedAt) continue;
    await safeTouch({ clientId: o.clientId, kind: 'events.op', summary: summaryOfOp(o) });
  }
}

/**
 * D-HL-19 — pastille de chaque évènement qui a un geste en attente d'envoi (refusés exclus) : une suppression
 * l'emporte, sinon le dernier geste saisi.
 */
export function pendingOpByEvent(local: EventsLocal): Map<string, EventOpKind> {
  const out = new Map<string, EventOpKind>();
  const ops = Object.values(local.ops)
    .filter((o) => !o.rejected)
    .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
  for (const o of ops) {
    if (out.get(o.eventId) === 'delete') continue;
    out.set(o.eventId, o.op);
  }
  return out;
}
