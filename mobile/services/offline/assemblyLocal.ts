import { keptUntilRemoved } from '@/utils/closedOnDate';
import { newEventClientId } from '@/services/eventQueue';
import {
  dismissRejected,
  getOutboxSnapshot,
  removeFromOutbox,
  subscribeOutbox,
  touchOutbox,
  type OutboxSummary,
  type SendFailure,
} from '@/services/offline/outbox';
import { createLocalStore, isLocalRef, localRef, refClientId } from '@/services/offline/lotKit';
import { LOCAL_RESOURCE } from '@/services/offline/assemblyCache';
import type { AssemblyGuestKind } from '@/services/assemblyApi';

/**
 * D-HL-16 / D-HL-21 / D-HL-22 (JP 07/12, lot OFF-3, contrat 07_12_2026/04 §6.4) — MAGASIN LOCAL de la Vie d'assemblée
 * (`assembly.local`, ressource d'ÉCRITURE de l'`ownedStore` : gardée à la déconnexion et si un AUTRE compte prend
 * le téléphone, JP 29/12). Toute écriture du lot y est d'abord enregistrée, PUIS mise en file (`touchOutbox`) : l'écran ne
 * attend jamais le serveur (RG-HL-41). Le corps est construit à l'envoi depuis ce magasin (RG-HL-43,
 * `services/offline/assemblySync.ts`).
 *
 * <ul>
 *   <li>{@link LocalGuest} — personne sans l'application créée sur le téléphone ; identifiant TEMPORAIRE `l-{clientId}`
 *       cochable aussitôt dans un CR, remplacé par l'id du serveur à l'acceptation (D-HL-22).</li>
 *   <li>{@link LocalMeeting} — CR créé, modifié ou supprimé sur le téléphone. Un CR du serveur n'a qu'UN objet local à
 *       la fois (recherche par `serverId`). Identifiant d'écran d'un CR local : `l-{clientId}`.</li>
 * </ul>
 *
 * <p>Écarts au contrat §6.4 (consignés au §14.A) : champs EN PLUS `postAttempted` (A8 : une création déjà tentée ne se
 * retire plus de la file, elle part puis est supprimée), `opChangedAt` (un PATCH dont la réponse s'est perdue, puis
 * modifié, est rejoué PUIS suivi d'un PATCH neuf : ni écrasement silencieux, ni faux conflit), `guestLabels` /
 * `attendeeNames` (noms connus à l'enregistrement : CR lisible hors ligne et refus partiel nommé), `rejectedAt`.
 */

export interface LocalGuest {
  clientId: string;
  unitId: string;
  displayName: string;
  kind: AssemblyGuestKind;
  changedAt: string;
  acceptedChangedAt: string | null;
  serverId: string | null;
  rejected: SendFailure | null;
  rejectedAt?: string | null;
}

export interface LocalMeetingState {
  meetingDate: string;
  breadBreaking: boolean;
  attendeeIds: string[];
  moduleId: string | null;
  chapterIds: string[];
  /** Id du serveur OU `l-{clientId}` d'une {@link LocalGuest}. */
  guestRefs: string[];
  /** Texte brut ; `''` = vide. */
  notes: string;
  /** null = NE PAS ENVOYER (sujets non visibles, RG-JRN-10 / 13 : jamais d'effacement des sujets d'un autre). */
  prayerTopics: string | null;
}

export interface LocalMeeting {
  /** Création : `clientId` du POST ; modification d'un CR du serveur : UUID neuf. */
  clientId: string;
  unitId: string;
  unitName: string;
  /** CR du serveur modifié, ou posé à l'acceptation d'une création. */
  serverId: string | null;
  /** `updatedAt ?? createdAt` du dernier écho / du cache au moment de la 1re modification. */
  baseUpdatedAt: string | null;
  /** `clientId` du prochain PATCH (identifiant d'opération) ; tiré à l'envoi s'il est null. */
  opId: string | null;
  /** `changedAt` de l'état envoyé avec `opId` (écart §14.A). */
  opChangedAt: string | null;
  /** La création a déjà été tentée (écart §14.A) : elle ne se retire plus de la file. */
  postAttempted: boolean;
  /** Création locale : true (l'auteur est dirigeant) ; sinon celui du détail en cache. */
  prayerTopicsVisible: boolean;
  state: LocalMeetingState;
  deleted: boolean;
  changedAt: string;
  acceptedChangedAt: string | null;
  rejected: SendFailure | null;
  rejectedAt?: string | null;
  /** Personnes retirées à l'envoi (refus partiel). */
  droppedGuests: { name: string; code: string }[];
  /** Noms et types connus des personnes cochées (par référence), pour l'affichage hors ligne. */
  guestLabels: Record<string, { name: string; kind: AssemblyGuestKind }>;
  /** Noms connus des comptes cochés (par userId), pour l'affichage hors ligne. */
  attendeeNames: Record<string, string>;
}

export interface AssemblyLocal {
  guests: Record<string, LocalGuest>;
  meetings: Record<string, LocalMeeting>;
}

function isAssemblyLocal(v: unknown): v is AssemblyLocal {
  const o = v as Partial<AssemblyLocal> | null;
  return !!o && typeof o.guests === 'object' && o.guests !== null && typeof o.meetings === 'object' && o.meetings !== null;
}

export const assemblyLocalStore = createLocalStore<AssemblyLocal>(
  LOCAL_RESOURCE,
  () => ({ guests: {}, meetings: {} }),
  isAssemblyLocal,
);

/** Le magasin, à jour en direct. ⚠ Vérifier `ownerId === me.id` avant d'afficher. */
export function useAssemblyLocal(): { ownerId: string | null; value: AssemblyLocal } {
  return assemblyLocalStore.use();
}

const PURGE_REJECTED_MS = 30 * 24 * 3_600_000; // Q12

// ─── Outils ───────────────────────────────────────────────────────────────────────────────────

let lastStamp: string | null = null;
/** Horodatage strictement croissant (deux modifications dans la même milliseconde restent distinctes). */
function stamp(): string {
  let t = Date.now();
  const prev = lastStamp ? Date.parse(lastStamp) : NaN;
  if (!Number.isNaN(prev) && t <= prev) t = prev + 1;
  lastStamp = new Date(t).toISOString();
  return lastStamp;
}

/** RG-JRN-02 / 04 : nom normalisé (espaces rognés et réduits, casse ignorée). */
export function normalizeGuestName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** `YYYY-MM-DD` → `DD/MM/YYYY` (libellé neutre, stocké dans la file : lisible hors ligne). */
function displayDay(day: string): string {
  const [y, m, d] = day.split('-');
  return y && m && d ? `${d}/${m}/${y}` : day;
}

/** RG-HL-49 — libellé d'un élément de file, calculé à la mise en file (aucun sujet de prière, aucun contenu). */
export function meetingSummary(
  m: Pick<LocalMeeting, 'deleted' | 'serverId' | 'unitName' | 'state'>,
  partial = false,
): OutboxSummary {
  const titleKey = partial
    ? 'offline.assembly.kinds.meetingGuests'
    : m.deleted
      ? 'offline.assembly.kinds.meetingDelete'
      : m.serverId
        ? 'offline.assembly.kinds.meetingUpdate'
        : 'offline.assembly.kinds.meetingCreate';
  return { titleKey, params: { unit: m.unitName, date: displayDay(m.state.meetingDate) } };
}

function guestSummary(g: LocalGuest): OutboxSummary {
  return { titleKey: 'offline.assembly.kinds.guest', params: { name: g.displayName } };
}

/**
 * Mise en file APRÈS l'écriture du magasin (deux écritures non atomiques) : un échec ici (pas de compte, disque plein)
 * ne perd rien — `assembly.local` fait foi et {@link requeueUnsent} remet en file à la prochaine prise de possession.
 */
async function safeTouch(input: Parameters<typeof touchOutbox>[0]): Promise<void> {
  try {
    await touchOutbox(input);
  } catch {
    // Rattrapé par requeueUnsent.
  }
}

const value = () => assemblyLocalStore.get().value;

export function findLocalGuest(clientId: string): LocalGuest | undefined {
  return value().guests[clientId];
}

export function findLocalMeeting(clientId: string): LocalMeeting | undefined {
  return value().meetings[clientId];
}

/**
 * CR locaux acceptés puis retirés du magasin, dans CETTE session : `clientId` → id du serveur. Un écran ouvert sur
 * `l-{clientId}` suit ainsi son CR après l'acceptation (§6.4 : un `l-…` qui a reçu son id redirige vers celui-ci).
 */
const acceptedServerIds = new Map<string, string>();

/** Id du serveur d'un CR local (objet vivant, ou accepté et retiré dans cette session) ; null s'il n'en a pas encore. */
export function serverIdOfLocal(clientId: string): string | null {
  return findLocalMeeting(clientId)?.serverId ?? acceptedServerIds.get(clientId) ?? null;
}

/** L'objet local d'un CR du serveur (un seul à la fois). */
export function localMeetingForServer(serverId: string): LocalMeeting | undefined {
  return Object.values(value().meetings).find((m) => m.serverId === serverId);
}

/** Pas encore accepté dans son état courant (en file ou refusé). */
export function isPending(o: { changedAt: string; acceptedChangedAt: string | null }): boolean {
  return o.acceptedChangedAt !== o.changedAt;
}

/** Une référence de personne → id du serveur si la personne locale est acceptée, sinon la référence telle quelle. */
export function resolveGuestRef(ref: string): string {
  if (!isLocalRef(ref)) return ref;
  const g = findLocalGuest(refClientId(ref) ?? '');
  return g?.serverId ?? ref;
}

// ─── Personnes sans l'application ─────────────────────────────────────────────────────────────

/**
 * D-HL-22 — ajoute une personne sur le téléphone puis la met en file (`assembly.guest`). Une personne locale ACTIVE de
 * même nom normalisé dans la même assemblée est renvoyée telle quelle (pas de doublon local). null sans compte.
 */
export async function addLocalGuest(input: {
  unitId: string;
  displayName: string;
  kind: AssemblyGuestKind;
}): Promise<LocalGuest | null> {
  if (!assemblyLocalStore.get().ownerId) return null;
  const displayName = input.displayName.trim().replace(/\s+/g, ' ');
  const norm = normalizeGuestName(displayName);
  const same = Object.values(value().guests).find(
    (g) => g.unitId === input.unitId && !g.rejected && normalizeGuestName(g.displayName) === norm,
  );
  if (same) return same;
  const g: LocalGuest = {
    clientId: newEventClientId(),
    unitId: input.unitId,
    displayName,
    kind: input.kind,
    changedAt: stamp(),
    acceptedChangedAt: null,
    serverId: null,
    rejected: null,
    rejectedAt: null,
  };
  // D-HL-31 (JP 07/12) : disque plein → rien en mémoire ni en file, l'écran le dit (RG-HL-52).
  if (!(await assemblyLocalStore.commit((v) => ({ ...v, guests: { ...v.guests, [g.clientId]: g } })))) return null;
  await safeTouch({ clientId: g.clientId, kind: 'assembly.guest', summary: guestSummary(g) });
  return g;
}

// ─── Comptes rendus ───────────────────────────────────────────────────────────────────────────

export interface SaveMeetingInput {
  /** Modification d'un CR local (`l-{clientId}`). */
  localClientId?: string | null;
  /** Modification d'un CR du serveur. */
  serverId?: string | null;
  unitId: string;
  unitName: string;
  state: LocalMeetingState;
  /** `updatedAt ?? createdAt` du détail en cache (1re modification d'un CR du serveur). */
  baseUpdatedAt: string | null;
  prayerTopicsVisible: boolean;
  guestLabels: LocalMeeting['guestLabels'];
  attendeeNames: LocalMeeting['attendeeNames'];
}

/**
 * RG-HL-41 — enregistre un CR (création ou modification) sur le téléphone, puis `touchOutbox('assembly.meeting')`.
 * Renvoie le `clientId` de l'objet local (null sans compte). `prayerTopics` doit déjà valoir null si les sujets ne
 * sont pas visibles (garde-fou de l'écran) ; il est forcé à null ici aussi quand `prayerTopicsVisible` est faux.
 */
export async function saveLocalMeeting(input: SaveMeetingInput): Promise<string | null> {
  if (!assemblyLocalStore.get().ownerId) return null;
  const existing =
    (input.localClientId ? findLocalMeeting(input.localClientId) : undefined) ??
    (input.serverId ? localMeetingForServer(input.serverId) : undefined);
  const visible = existing ? existing.prayerTopicsVisible : input.prayerTopicsVisible;
  const state: LocalMeetingState = {
    ...input.state,
    // D-HL-22 : une personne locale déjà acceptée part sous l'id du serveur.
    guestRefs: [...new Set(input.state.guestRefs.map(resolveGuestRef))],
    prayerTopics: visible ? input.state.prayerTopics : null,
  };
  const changedAt = stamp();
  const next: LocalMeeting = existing
    ? {
        ...existing,
        unitName: input.unitName || existing.unitName,
        state,
        deleted: false,
        changedAt,
        rejected: null,
        rejectedAt: null,
        guestLabels: { ...existing.guestLabels, ...input.guestLabels },
        attendeeNames: { ...existing.attendeeNames, ...input.attendeeNames },
      }
    : {
        clientId: newEventClientId(),
        unitId: input.unitId,
        unitName: input.unitName,
        serverId: input.serverId ?? null,
        baseUpdatedAt: input.serverId ? input.baseUpdatedAt : null,
        opId: null,
        opChangedAt: null,
        postAttempted: false,
        prayerTopicsVisible: input.serverId ? input.prayerTopicsVisible : true,
        state: { ...state, prayerTopics: input.serverId && !input.prayerTopicsVisible ? null : state.prayerTopics },
        deleted: false,
        changedAt,
        acceptedChangedAt: null,
        rejected: null,
        rejectedAt: null,
        droppedGuests: [],
        guestLabels: input.guestLabels,
        attendeeNames: input.attendeeNames,
      };
  // D-HL-31 (JP 07/12) : disque plein → rien en mémoire ni en file, l'écran garde la saisie (RG-HL-52).
  if (!(await assemblyLocalStore.commit((v) => ({ ...v, meetings: { ...v.meetings, [next.clientId]: next } })))) return null;
  if (existing?.rejected) await dismissQuietly(next.clientId);
  await safeTouch({ clientId: next.clientId, kind: 'assembly.meeting', summary: meetingSummary(next) });
  return next.clientId;
}

/**
 * Supprime un CR (§6.5) : création jamais tentée → retirée de la file et du téléphone, rien n'est envoyé (A8) ;
 * création refusée → retirée ; sinon `deleted = true` puis mise en file (`DELETE`, ou `POST` puis `DELETE` si la
 * création a été tentée sans réponse). `base` sert quand le CR du serveur n'a pas encore d'objet local.
 */
export async function deleteLocalMeeting(input: {
  localClientId?: string | null;
  serverId?: string | null;
  base?: Omit<SaveMeetingInput, 'localClientId' | 'serverId'> | null;
}): Promise<'removed' | 'queued' | null> {
  if (!assemblyLocalStore.get().ownerId) return null;
  const existing =
    (input.localClientId ? findLocalMeeting(input.localClientId) : undefined) ??
    (input.serverId ? localMeetingForServer(input.serverId) : undefined);
  if (existing && !existing.serverId && (existing.rejected || !existing.postAttempted)) {
    if (await removeFromOutbox(existing.clientId)) {
      await removeLocalObjects([], [existing.clientId]);
      await dismissQuietly(existing.clientId);
      return 'removed';
    }
    // Envoi en vol : la suppression part après lui (POST puis DELETE).
  }
  let target: LocalMeeting | null = null;
  if (existing) {
    target = { ...existing, deleted: true, changedAt: stamp(), rejected: null, rejectedAt: null };
  } else if (input.serverId && input.base) {
    const b = input.base;
    target = {
      clientId: newEventClientId(),
      unitId: b.unitId,
      unitName: b.unitName,
      serverId: input.serverId,
      baseUpdatedAt: b.baseUpdatedAt,
      opId: null,
      opChangedAt: null,
      postAttempted: false,
      prayerTopicsVisible: b.prayerTopicsVisible,
      state: { ...b.state, prayerTopics: null },
      deleted: true,
      changedAt: stamp(),
      acceptedChangedAt: null,
      rejected: null,
      rejectedAt: null,
      droppedGuests: [],
      guestLabels: b.guestLabels,
      attendeeNames: b.attendeeNames,
    };
  }
  if (!target) return null;
  const t = target;
  // D-HL-31 (JP 07/12) : disque plein → rien en mémoire ni en file, l'écran le dit (RG-HL-52).
  if (!(await assemblyLocalStore.commit((v) => ({ ...v, meetings: { ...v.meetings, [t.clientId]: t } })))) return null;
  if (existing?.rejected) await dismissQuietly(t.clientId);
  await safeTouch({ clientId: t.clientId, kind: 'assembly.meeting', summary: meetingSummary(t) });
  return 'queued';
}

/** RG-HL-44 « Renvoyer » : même `clientId`, refus levé, `changedAt` neuf, remis en file. */
export async function resendLocal(kind: 'guest' | 'meeting', clientId: string): Promise<void> {
  const changedAt = stamp();
  let summary: OutboxSummary | null = null;
  await assemblyLocalStore.update((v) => {
    if (kind === 'guest') {
      const g = v.guests[clientId];
      if (!g) return v;
      const next = { ...g, rejected: null, rejectedAt: null, changedAt };
      summary = guestSummary(next);
      return { ...v, guests: { ...v.guests, [clientId]: next } };
    }
    const m = v.meetings[clientId];
    if (!m) return v;
    const next = { ...m, rejected: null, rejectedAt: null, changedAt, droppedGuests: [] };
    summary = meetingSummary(next);
    return { ...v, meetings: { ...v.meetings, [clientId]: next } };
  });
  if (!summary) return;
  await dismissQuietly(clientId);
  await safeTouch({ clientId, kind: kind === 'guest' ? 'assembly.guest' : 'assembly.meeting', summary });
}

/**
 * RG-HL-44 « Retirer » / « Abandonner ma version » / « Reprendre la version du serveur » : l'objet local disparaît (le CR
 * du serveur, s'il existe, reste tel quel), son refus aussi. `false` si un envoi est en vol (réessayer ensuite).
 */
export async function discardLocal(kind: 'guest' | 'meeting', clientId: string): Promise<boolean> {
  if (!(await removeFromOutbox(clientId))) {
    // Déjà accepté une fois (modification d'un CR du serveur) : la file le garde ; un objet REFUSÉ n'y est plus.
    const o = kind === 'guest' ? findLocalGuest(clientId) : findLocalMeeting(clientId);
    if (!o?.rejected) return false;
  }
  await removeLocalObjects(kind === 'guest' ? [clientId] : [], kind === 'meeting' ? [clientId] : []);
  await dismissQuietly(clientId);
  return true;
}

/**
 * Conflit `MEETING_CHANGED_SINCE` (§6.5) « Garder ma version » — EN LIGNE : l'écran a relu le détail ; sa date devient
 * la base, le refus est levé et l'objet repart (même `clientId`, opération neuve).
 */
export async function keepMine(clientId: string, serverStamp: string | null): Promise<void> {
  const changedAt = stamp();
  let summary: OutboxSummary | null = null;
  await assemblyLocalStore.update((v) => {
    const m = v.meetings[clientId];
    if (!m) return v;
    const next: LocalMeeting = {
      ...m,
      baseUpdatedAt: serverStamp,
      opId: null,
      opChangedAt: null,
      rejected: null,
      rejectedAt: null,
      changedAt,
    };
    summary = meetingSummary(next);
    return { ...v, meetings: { ...v.meetings, [clientId]: next } };
  });
  if (!summary) return;
  await dismissQuietly(clientId);
  await safeTouch({ clientId, kind: 'assembly.meeting', summary });
}

async function dismissQuietly(clientId: string): Promise<void> {
  try {
    await dismissRejected(clientId);
    await dismissRejected(`${clientId}:guests`);
  } catch {
    // Sans compte : rien à retirer.
  }
}

async function removeLocalObjects(guestIds: string[], meetingIds: string[]): Promise<void> {
  if (guestIds.length === 0 && meetingIds.length === 0) return;
  await assemblyLocalStore.update((v) => {
    const guests = { ...v.guests };
    const meetings = { ...v.meetings };
    guestIds.forEach((id) => delete guests[id]);
    meetingIds.forEach((id) => delete meetings[id]);
    return { guests, meetings };
  });
}

// ─── Issues d'envoi (appelées par le gestionnaire de file, jeton épinglé) ─────────────────────

/** Avant un `POST meetings` : la création est désormais « tentée » (A8). */
export async function markPostAttempted(clientId: string): Promise<void> {
  await assemblyLocalStore.update((v) => {
    const m = v.meetings[clientId];
    if (!m || m.postAttempted) return v;
    return { ...v, meetings: { ...v.meetings, [clientId]: { ...m, postAttempted: true } } };
  });
}

/** Pose l'identifiant d'opération AVANT le `PATCH` (persisté : un rejeu après une réponse perdue réutilise le même). */
export async function setMeetingOp(clientId: string, opId: string, opChangedAt: string): Promise<void> {
  await assemblyLocalStore.update((v) => {
    const m = v.meetings[clientId];
    if (!m) return v;
    return { ...v, meetings: { ...v.meetings, [clientId]: { ...m, opId, opChangedAt } } };
  });
}

/** Une création a reçu son id du serveur (201, ou 200 de rejeu avant le PATCH qui suit). */
export async function setMeetingServer(clientId: string, serverId: string, baseUpdatedAt: string | null): Promise<void> {
  await assemblyLocalStore.update((v) => {
    const m = v.meetings[clientId];
    if (!m) return v;
    return { ...v, meetings: { ...v.meetings, [clientId]: { ...m, serverId, baseUpdatedAt } } };
  });
}

/**
 * Personne acceptée (201 / 200 / adoption) : `serverId` posé, et toute référence `l-{clientId}` des CR locaux remplacée
 * par l'id du serveur (sans toucher à leur `changedAt` : l'état envoyé est le même).
 */
export async function guestAccepted(clientId: string, serverId: string, sentChangedAt: string): Promise<void> {
  const ref = localRef(clientId);
  await assemblyLocalStore.update((v) => {
    const g = v.guests[clientId];
    if (!g) return v;
    const meetings: Record<string, LocalMeeting> = {};
    for (const [k, m] of Object.entries(v.meetings)) {
      if (!m.state.guestRefs.includes(ref)) {
        meetings[k] = m;
        continue;
      }
      const label = m.guestLabels[ref];
      meetings[k] = {
        ...m,
        state: { ...m.state, guestRefs: [...new Set(m.state.guestRefs.map((r) => (r === ref ? serverId : r)))] },
        guestLabels: label ? { ...m.guestLabels, [serverId]: label } : m.guestLabels,
      };
    }
    return {
      guests: { ...v.guests, [clientId]: { ...g, serverId, acceptedChangedAt: sentChangedAt, rejected: null } },
      meetings,
    };
  });
}

/**
 * CR accepté (écho déjà écrit dans les caches) : inchangé depuis l'envoi → l'objet local disparaît (RG-HL-44 : purge des
 * objets acceptés) ; modifié pendant l'envoi → il reste, avec la nouvelle base, et repart (opération neuve).
 */
export async function meetingAccepted(
  clientId: string,
  sentChangedAt: string,
  serverId: string,
  serverStamp: string | null,
): Promise<void> {
  await assemblyLocalStore.update((v) => {
    const m = v.meetings[clientId];
    if (!m) return v;
    const meetings = { ...v.meetings };
    acceptedServerIds.set(clientId, serverId);
    if (m.changedAt === sentChangedAt) {
      delete meetings[clientId];
    } else {
      meetings[clientId] = {
        ...m,
        serverId,
        baseUpdatedAt: serverStamp,
        acceptedChangedAt: sentChangedAt,
        opId: null,
        opChangedAt: null,
        droppedGuests: [],
        rejected: null,
      };
    }
    return { ...v, meetings };
  });
}

/** CR supprimé côté serveur (204 / 404) : l'objet local disparaît. */
export async function meetingGone(clientId: string): Promise<void> {
  await removeLocalObjects([], [clientId]);
}

/** D-HL-18 — refus : l'objet reste sur le téléphone avec sa raison (« Non envoyé »). */
export async function markLocalRejected(kind: 'guest' | 'meeting', clientId: string, failure: SendFailure): Promise<void> {
  const at = new Date().toISOString();
  await assemblyLocalStore.update((v) => {
    if (kind === 'guest') {
      const g = v.guests[clientId];
      return g ? { ...v, guests: { ...v.guests, [clientId]: { ...g, rejected: failure, rejectedAt: at } } } : v;
    }
    const m = v.meetings[clientId];
    return m ? { ...v, meetings: { ...v.meetings, [clientId]: { ...m, rejected: failure, rejectedAt: at } } } : v;
  });
}

/** Refus partiel « Personnes non cochées » : noms et codes gardés sur l'objet tant qu'il vit. */
export async function setDroppedGuests(clientId: string, dropped: { name: string; code: string }[]): Promise<void> {
  await assemblyLocalStore.update((v) => {
    const m = v.meetings[clientId];
    if (!m) return v;
    return { ...v, meetings: { ...v.meetings, [clientId]: { ...m, droppedGuests: dropped } } };
  });
}

// ─── Prise de possession, purge, retrait depuis « Non synchronisé » ──────────────────────────

let generation = 0;
/** Refus vus dans la file : seul leur RETRAIT déclenche la suppression de l'objet local (RG-HL-44). */
const seenRejected = new Set<string>();

/**
 * RG-HL-42 / RG-HL-44 / RG-HL-48 — crochet `claim` : charge le magasin du compte, purge (refus de plus de 30 jours,
 * personnes acceptées que plus aucun CR local ne référence), reporte les refus retirés de « Non synchronisé », puis
 * remet en file tout objet ni accepté dans son état courant ni refusé, absent de la file.
 */
export async function claimAssemblyLocal(ownerId: string): Promise<void> {
  generation += 1;
  const myGen = generation;
  seenRejected.clear();
  await assemblyLocalStore.load(ownerId);
  if (myGen !== generation) return;
  await purge();
  if (myGen !== generation) return;
  reconcileDismissed(true);
  await requeueUnsent();
}

export function releaseAssemblyLocal(): void {
  generation += 1;
  seenRejected.clear();
  acceptedServerIds.clear();
  assemblyLocalStore.release();
}

async function purge(): Promise<void> {
  const now = Date.now();
  const v = value();
  const refs = new Set(Object.values(v.meetings).flatMap((m) => m.state.guestRefs));
  const oldRejected = (o: { rejected: SendFailure | null; rejectedAt?: string | null; changedAt: string }) =>
    !!o.rejected && !keptUntilRemoved(o.rejected) && now - Date.parse(o.rejectedAt ?? o.changedAt) > PURGE_REJECTED_MS;
  const guests = Object.values(v.guests)
    .filter((g) => oldRejected(g) || (!!g.serverId && !isPending(g) && !refs.has(localRef(g.clientId))))
    .map((g) => g.clientId);
  const meetings = Object.values(v.meetings)
    .filter((m) => oldRejected(m))
    .map((m) => m.clientId);
  await removeLocalObjects(guests, meetings);
}

async function requeueUnsent(): Promise<void> {
  const outbox = getOutboxSnapshot();
  const ownerId = assemblyLocalStore.get().ownerId;
  if (!ownerId || outbox.ownerId !== ownerId) return;
  const queued = new Set(outbox.pending.map((p) => p.clientId));
  const v = value();
  for (const g of Object.values(v.guests)) {
    if (queued.has(g.clientId) || g.rejected || !isPending(g)) continue;
    await safeTouch({ clientId: g.clientId, kind: 'assembly.guest', summary: guestSummary(g) });
  }
  for (const m of Object.values(v.meetings)) {
    if (queued.has(m.clientId) || m.rejected || !isPending(m)) continue;
    await safeTouch({ clientId: m.clientId, kind: 'assembly.meeting', summary: meetingSummary(m) });
  }
}

/**
 * RG-HL-44 — un refus retiré depuis « Synchronisation » (« Retirer ») supprime l'objet local ; un refus posé par la file
 * elle-même (400 d'un élément seul) est reporté sur l'objet.
 */
function reconcileDismissed(atLoad: boolean): void {
  const outbox = getOutboxSnapshot();
  const ownerId = assemblyLocalStore.get().ownerId;
  if (!ownerId || outbox.ownerId !== ownerId) return;
  const inRejected = new Map(outbox.rejected.map((r) => [r.id, r]));
  const inPending = new Set(outbox.pending.map((p) => p.clientId));
  const v = value();
  const goneGuests: string[] = [];
  const goneMeetings: string[] = [];
  const check = (kind: 'guest' | 'meeting', o: LocalGuest | LocalMeeting) => {
    if (!o.rejected) {
      const r = inRejected.get(o.clientId);
      // Un refus ANTÉRIEUR à la dernière modification (« Renvoyer », correction) ne vaut plus : jamais reposé.
      if (r && !inPending.has(o.clientId) && isPending(o) && Date.parse(r.rejectedAt) >= Date.parse(o.changedAt)) {
        void markLocalRejected(kind, o.clientId, r.failure);
      }
      return;
    }
    if (inRejected.has(o.clientId)) {
      seenRejected.add(o.clientId);
    } else if ((seenRejected.has(o.clientId) || atLoad) && !inPending.has(o.clientId)) {
      (kind === 'guest' ? goneGuests : goneMeetings).push(o.clientId);
    }
  };
  Object.values(v.guests).forEach((g) => check('guest', g));
  Object.values(v.meetings).forEach((m) => check('meeting', m));
  if (goneGuests.length === 0 && goneMeetings.length === 0) return;
  [...goneGuests, ...goneMeetings].forEach((id) => seenRejected.delete(id));
  void removeLocalObjects(goneGuests, goneMeetings);
}

subscribeOutbox(() => reconcileDismissed(false));
