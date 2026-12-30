import { keptUntilRemoved } from '@/utils/closedOnDate';
import {
  dismissRejected,
  getOutboxSnapshot,
  removeFromOutbox,
  subscribeOutbox,
  touchOutbox,
  type OutboxKind,
  type OutboxSummary,
  type SendFailure,
} from '@/services/offline/outbox';
import { offlineAccount, type LocalStore } from '@/services/offline/lotKit';
import type { MeResponse } from '@/services/authApi';
import { readCachedSession } from '@/services/sessionCache';

/**
 * D-HL-25 / D-HL-26 (JP 07/12, lot OFF-5, contrat 07_12_2026/04 §4 et §8) — outils communs aux magasins d'écriture du
 * lot OFF-5 (`care.local`, `teaching.local`). Propriété du lot OFF-5 (préfixe `care*` du §3.2) ; le socle n'est pas
 * touché.
 *
 * <p>Un magasin est un objet de COLLECTIONS (`{ notes: {…}, statuses: {…} }`), chaque collection rangeant des objets
 * en file ({@link QueuedObject}) sous une clé métier (id du membre, id du chapitre). Les règles RG-HL-41..44 sont
 * écrites ici une fois :
 * <ul>
 *   <li>RG-HL-41 : l'objet est écrit dans le magasin AVANT `touchOutbox` ; un échec de `touchOutbox` n'est jamais
 *       propagé à l'écran ({@link safeTouch}) — la remise en file de la prise de possession le rattrape ;</li>
 *   <li>RG-HL-42 : {@link requeueUnsent} remet en file tout objet ni accepté ni refusé absent de la file ;</li>
 *   <li>RG-HL-43 : {@link acceptSent} — l'état capturé à l'envoi devient `acceptedChangedAt` ; inchangé depuis, l'objet
 *       est retiré (son écho est écrit dans les caches par le gestionnaire) ;</li>
 *   <li>RG-HL-44 : refus posé sur l'objet ({@link markRejected}), « Renvoyer » ({@link resendObject}), « Retirer »
 *       ({@link discardObject}), retrait depuis « Non synchronisé » ({@link watchDismissed}), purge à 30 jours (Q12).</li>
 * </ul>
 */

export interface QueuedObject {
  clientId: string;
  /** Dernière modification locale (ISO, strictement croissante). */
  changedAt: string;
  /** `changedAt` du dernier état accepté par le serveur ; null = jamais. */
  acceptedChangedAt: string | null;
  rejected: SendFailure | null;
}

/** Magasin du lot : des collections d'objets en file. `type` (et non `interface`) pour l'assignabilité. */
export type Collections<O extends QueuedObject = QueuedObject> = Record<string, Record<string, O>>;

/** Q12 (JP 07/12) : un objet refusé est oublié au bout de 30 jours. */
export const REJECTED_PURGE_MS = 30 * 24 * 3600_000;

/** Horodatage strictement postérieur à `previous` (deux saisies dans la même milliseconde restent distinctes). */
export function nextStamp(previous: string | null | undefined): string {
  let t = Date.now();
  const prev = previous ? Date.parse(previous) : NaN;
  if (!Number.isNaN(prev) && t <= prev) t = prev + 1;
  return new Date(t).toISOString();
}

/** Objet en attente d'envoi (ni accepté dans son dernier état, ni refusé). */
export function isPendingObject(o: QueuedObject | null | undefined): boolean {
  return !!o && !o.rejected && o.acceptedChangedAt !== o.changedAt;
}

export interface Located<O extends QueuedObject> {
  collection: string;
  key: string;
  object: O;
}

export function findByClientId<O extends QueuedObject>(value: Collections<O>, clientId: string): Located<O> | null {
  for (const [collection, items] of Object.entries(value)) {
    for (const [key, object] of Object.entries(items ?? {})) {
      if (object?.clientId === clientId) return { collection, key, object };
    }
  }
  return null;
}

function allObjects<O extends QueuedObject>(value: Collections<O>): Located<O>[] {
  const out: Located<O>[] = [];
  for (const [collection, items] of Object.entries(value)) {
    for (const [key, object] of Object.entries(items ?? {})) {
      if (object && typeof object.clientId === 'string') out.push({ collection, key, object });
    }
  }
  return out;
}

/** Copie de `value` où l'objet `clientId` est remplacé (`null` = supprimé). */
export function replaceByClientId<T extends Collections>(
  value: T,
  clientId: string,
  next: (o: QueuedObject) => QueuedObject | null,
): T {
  const found = findByClientId(value, clientId);
  if (!found) return value;
  const items = { ...value[found.collection] };
  const replaced = next(found.object);
  if (replaced) items[found.key] = replaced;
  else delete items[found.key];
  return { ...value, [found.collection]: items } as T;
}

/** Copie de `value` sans les objets dont le `clientId` est dans `ids`. */
function removeClientIds<T extends Collections>(value: T, ids: Set<string>): T {
  const out: Record<string, Record<string, QueuedObject>> = {};
  for (const [collection, items] of Object.entries(value)) {
    out[collection] = Object.fromEntries(
      Object.entries(items ?? {}).filter(([, o]) => !ids.has(o.clientId)),
    );
  }
  return out as T;
}

/** RG-HL-41 : jamais propagé (déconnexion entre les deux écritures, disque plein) — rattrapé par {@link requeueUnsent}. */
export async function safeTouch(input: { clientId: string; kind: OutboxKind; summary: OutboxSummary }): Promise<void> {
  try {
    await touchOutbox(input);
  } catch {
    // Rattrapé à la prochaine prise de possession (RG-HL-42).
  }
}

/**
 * RG-HL-43 — réponse positive du serveur pour l'état capturé `sentChangedAt` (local) : objet inchangé depuis →
 * retiré ; modifié pendant l'envoi → gardé, `acceptedChangedAt` posé (la file le renvoie d'elle-même).
 */
export async function acceptSent<T extends Collections>(
  store: LocalStore<T>,
  clientId: string,
  sentChangedAt: string,
  patch?: (o: QueuedObject) => QueuedObject,
): Promise<void> {
  await store.update((value) =>
    replaceByClientId(value, clientId, (o) => {
      if (o.changedAt === sentChangedAt) return null;
      const base = patch ? patch(o) : o;
      return { ...base, acceptedChangedAt: sentChangedAt, rejected: null };
    }),
  );
}

/** RG-HL-44 — refus posé sur l'objet (il reste affiché « Non envoyé » sur l'écran du module). */
export async function markRejected<T extends Collections>(
  store: LocalStore<T>,
  clientId: string,
  failure: SendFailure,
  patch?: (o: QueuedObject) => QueuedObject,
): Promise<void> {
  await store.update((value) =>
    replaceByClientId(value, clientId, (o) => ({ ...(patch ? patch(o) : o), rejected: failure })),
  );
}

/** RG-HL-44 — « Renvoyer » : refus levé, `changedAt` neuf, même `clientId` remis en file. */
export async function resendObject<T extends Collections>(
  store: LocalStore<T>,
  clientId: string,
  kind: OutboxKind,
  summary: OutboxSummary,
): Promise<void> {
  let found = false;
  await store.update((value) =>
    replaceByClientId(value, clientId, (o) => {
      found = true;
      return { ...o, rejected: null, changedAt: nextStamp(o.changedAt) };
    }),
  );
  if (found) await safeTouch({ clientId, kind, summary });
}

/**
 * RG-HL-44 — « Retirer » depuis l'écran du module : l'objet local disparaît, son refus aussi. Un envoi en vol ou un
 * état déjà accepté (`removeFromOutbox` faux) : l'objet est gardé, `false` est renvoyé (l'écran le dit).
 */
export async function discardObject<T extends Collections>(store: LocalStore<T>, clientId: string): Promise<boolean> {
  const removed = await removeFromOutbox(clientId).catch(() => false);
  if (!removed) return false;
  await store.update((value) => replaceByClientId(value, clientId, () => null));
  seenRejected.delete(clientId);
  await dismissRejected(clientId).catch(() => undefined);
  return true;
}

/** RG-HL-42 — remise en file, à la prise de possession, de tout objet ni accepté ni refusé absent de la file. */
export async function requeueUnsent<T extends Collections>(
  store: LocalStore<T>,
  queueOf: (located: Located<QueuedObject>) => { kind: OutboxKind; summary: OutboxSummary } | null,
): Promise<void> {
  const { ownerId, value } = store.get();
  const outbox = getOutboxSnapshot();
  if (!ownerId || outbox.ownerId !== ownerId) return;
  const queued = new Set(outbox.pending.map((p) => p.clientId));
  for (const located of allObjects(value)) {
    const o = located.object;
    if (queued.has(o.clientId) || !isPendingObject(o)) continue;
    const q = queueOf(located);
    if (q) await safeTouch({ clientId: o.clientId, kind: q.kind, summary: q.summary });
  }
}

/** Q12 — purge, au chargement, des objets refusés depuis plus de 30 jours (et de leur refus dans la file). */
export async function purgeOldRejected<T extends Collections>(store: LocalStore<T>): Promise<void> {
  const now = Date.now();
  const old = allObjects(store.get().value)
    .map((l) => l.object)
    .filter((o) => o.rejected && !keptUntilRemoved(o.rejected) && now - Date.parse(o.changedAt) > REJECTED_PURGE_MS)
    .map((o) => o.clientId);
  if (old.length === 0) return;
  const ids = new Set(old);
  await store.update((value) => removeClientIds(value, ids));
  for (const id of old) await dismissRejected(id).catch(() => undefined);
}

// ─── Retrait depuis « Non synchronisé » ───────────────────────────────────────────────────────

/** Refus effectivement vus dans la file : seul leur RETRAIT (et non l'instant qui précède leur ajout) fait le ménage. */
const seenRejected = new Set<string>();

/**
 * RG-HL-44 — suit la file pour un magasin : un objet refusé dont le refus a disparu de « Non synchronisé » (retiré
 * depuis `/sync`) est supprimé ; un refus posé par la file elle-même (400 d'un élément seul) est reporté sur l'objet.
 * `reconcile(true)` au chargement du magasin. Renvoie la fonction de rapprochement.
 */
export function watchDismissed<T extends Collections>(store: LocalStore<T>): (atLoad: boolean) => void {
  const reconcile = (atLoad: boolean) => {
    const { ownerId, value } = store.get();
    const outbox = getOutboxSnapshot();
    if (!ownerId || outbox.ownerId !== ownerId) return;
    const inRejected = new Map(outbox.rejected.map((r) => [r.id, r]));
    const inPending = new Set(outbox.pending.map((p) => p.clientId));
    const dismissed = new Set<string>();
    const unmarked: { clientId: string; failure: SendFailure }[] = [];
    for (const { object: o } of allObjects(value)) {
      const r = inRejected.get(o.clientId);
      if (!o.rejected) {
        // Refus postérieur à la dernière saisie, posé par la file (et non par le gestionnaire).
        if (r && Date.parse(r.rejectedAt) > Date.parse(o.changedAt)) {
          unmarked.push({ clientId: o.clientId, failure: r.failure });
        }
        continue;
      }
      if (r) seenRejected.add(o.clientId);
      else if ((seenRejected.has(o.clientId) || atLoad) && !inPending.has(o.clientId)) dismissed.add(o.clientId);
    }
    for (const u of unmarked) void markRejected(store, u.clientId, u.failure);
    if (dismissed.size === 0) return;
    dismissed.forEach((id) => seenRejected.delete(id));
    void store.update((v) => removeClientIds(v, dismissed));
  };
  subscribeOutbox(() => reconcile(false));
  return reconcile;
}

// ─── Magasin prêt (revue 07/12) ───────────────────────────────────────────────────────────────

/**
 * Revue 07/12 (RG-HL-41, « aucune perte silencieuse ») : attend que le magasin d'un lot soit chargé pour un compte
 * (juste après la connexion, les crochets de compte tournent l'un après l'autre). true dès qu'il l'est, false au bout
 * de `timeoutMs` : l'appelant LÈVE alors, et l'écran garde la saisie avec `errors.saveFailed`.
 */
export function waitStoreReady<T>(store: LocalStore<T>, timeoutMs = 5_000): Promise<boolean> {
  if (store.get().ownerId) return Promise.resolve(true);
  return new Promise((resolve) => {
    let unsubscribe: () => void = () => undefined;
    const timer = setTimeout(() => {
      unsubscribe();
      resolve(!!store.get().ownerId);
    }, timeoutMs);
    unsubscribe = store.subscribe(() => {
      if (!store.get().ownerId) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(true);
    });
  });
}

// ─── Compte d'une tâche de téléchargement ─────────────────────────────────────────────────────

/**
 * Profil et modules du propriétaire pour une tâche OFF-5 (`offlineAccount` du socle), avec une garde de plus : profil
 * absent, ou modules pas encore reçus (`/accessible-modules` arrive APRÈS la connexion, et `offlineAccount` les lit
 * alors `[]`) → la tâche LÈVE au lieu de conclure « module absent » : elle ne retire rien et sera retentée au passage
 * suivant (sinon elle effacerait les caches et ne repasserait qu'au bout de son intervalle). Écart consigné au §14.C.
 */
export async function taskAccount(
  ctx: { ownerId: string; token: string },
  needModules: boolean,
): Promise<{ me: MeResponse; modules: string[] }> {
  const account = await offlineAccount(ctx);
  if (!account) throw new Error('OFFLINE_ACCOUNT_UNKNOWN');
  if (needModules) {
    const cached = await readCachedSession(ctx.token);
    if (!cached || cached.modules == null) throw new Error('OFFLINE_ACCOUNT_UNKNOWN');
  }
  return account;
}
