import { useSyncExternalStore } from 'react';
import type { AxiosRequestConfig } from 'axios';
import type { MeResponse } from '@/services/authApi';
import { readCachedSession } from '@/services/sessionCache';
import { isTransportFailure, SYNC_TIMEOUT_MS } from '@/services/offline/network';
import { toSendFailure, type SendFailure } from '@/services/offline/outbox';
import { type OwnedEnvelope, readOwned, readOwnedStrict, removeOwned, writeOwned } from '@/services/offline/ownedStore';

/**
 * D-HL-15 / D-HL-17 (JP 07/12, avenant A1 au socle, contrat 07_12_2026/04 §2.3) — BOÎTE À OUTILS COMMUNE des lots
 * OFF-2..5 (propriété du socle : aucun lot ne la modifie, R3). Identifiants temporaires, jeton épinglé, classement
 * standard d'un échec d'envoi, profil du propriétaire, noms de ressources dynamiques et index LRU, magasin local d'un
 * lot, espaces de traduction des refus.
 */

// ─── Identifiants temporaires (D-HL-22) ───────────────────────────────────────────────────────

/** Préfixe d'un identifiant TEMPORAIRE (objet créé hors ligne, pas encore connu du serveur) : `l-{clientId}`. */
export const LOCAL_REF_PREFIX = 'l-';

export function localRef(clientId: string): string {
  return `${LOCAL_REF_PREFIX}${clientId}`;
}

export function isLocalRef(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith(LOCAL_REF_PREFIX);
}

/** null si ce n'est pas un `l-…`. */
export function refClientId(ref: string): string | null {
  return isLocalRef(ref) ? ref.slice(LOCAL_REF_PREFIX.length) : null;
}

// ─── Jeton épinglé (RG-HL-45) ─────────────────────────────────────────────────────────────────

/** En-tête `Authorization` épinglé + délai (défaut SYNC_TIMEOUT_MS). */
export function pinned(token: string, timeout: number = SYNC_TIMEOUT_MS): AxiosRequestConfig {
  return { headers: { Authorization: `Bearer ${token}` }, timeout };
}

/** Codes de file posés par le téléphone lui-même (jamais par le serveur). */
export const WAITING_DEPENDENCY = 'OFFLINE_WAITING_DEPENDENCY';
export const DEPENDENCY_REJECTED = 'OFFLINE_DEPENDENCY_REJECTED';

// ─── Classement standard (D-HL-17) ────────────────────────────────────────────────────────────

export type ItemErrorAction = 'throw' | 'retry' | 'reject';

/** Modules (interrupteurs) : un 403 MODULE_ACCESS_DENIED sur l'un d'eux peut se lever — nouvel essai espacé (E6). */
const MODULE_CODES = new Set(['EVENTS', 'ASSEMBLY', 'MEMBER_CARE', 'DOCUMENTS', 'GOALS', 'STUDY']);
const API_CODE = /^[A-Z][A-Z0-9_]*$/;

/** D-HL-17 — classement standard d'un échec d'envoi d'UN élément (table du §2.3, dans cet ordre). */
export function classifyItemError(e: unknown): { action: ItemErrorAction; failure: SendFailure } {
  const failure = toSendFailure(e);
  const { status, code } = failure;
  if (isTransportFailure(e) || status === null) return { action: 'throw', failure };
  if (status === 401) return { action: 'throw', failure };
  if (status === 403) {
    // Jeton refusé : le serveur répond 403 sans corps (réalité du serveur, `isTeachingRefusal`).
    if (!code || !API_CODE.test(code)) return { action: 'throw', failure };
    if (code === 'MODULE_ACCESS_DENIED') {
      const moduleCode = failure.details?.moduleCode;
      return { action: typeof moduleCode === 'string' && MODULE_CODES.has(moduleCode) ? 'retry' : 'reject', failure };
    }
    return { action: 'reject', failure };
  }
  if (status === 429 || status === 502 || status === 503 || status === 504) return { action: 'throw', failure };
  if (status === 400) return { action: 'reject', failure: { ...failure, code: code ?? 'INVALID_REQUEST' } };
  if (status === 404) return { action: 'reject', failure: { ...failure, code: code ?? 'RESOURCE_NOT_FOUND' } };
  if (status === 409 || status === 410 || status === 422) return { action: 'reject', failure };
  return { action: 'retry', failure };
}

// ─── Profil du propriétaire ───────────────────────────────────────────────────────────────────

/**
 * Profil et modules du propriétaire, lus dans `sessionCache` (null si le cache est celui d'un autre compte / jeton, ou
 * si ses modules ne sont pas encore connus — juste après la connexion : une tâche ne doit alors rien retirer).
 */
export async function offlineAccount(ctx: {
  ownerId: string;
  token: string;
}): Promise<{ me: MeResponse; modules: string[] } | null> {
  try {
    const cached = await readCachedSession(ctx.token);
    if (!cached || cached.userId !== ctx.ownerId || cached.me.id !== ctx.ownerId || !cached.modules) return null;
    return { me: cached.me, modules: cached.modules };
  } catch {
    return null;
  }
}

// ─── Ressources dynamiques ────────────────────────────────────────────────────────────────────

/** JSON à clés triées (ordre d'insertion indifférent). */
function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(',')}}`;
}

function fnv1a32hex(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** Nom de ressource stable pour des paramètres : `${prefix}.${fnv1a32hex(JSON trié)}` (≤ 64 caractères si prefix ≤ 50). */
export function cacheKey(prefix: string, params: unknown): string {
  return `${prefix}.${fnv1a32hex(stableJson(params))}`;
}

interface CacheIndex {
  /** Ressource → dernier usage (ISO). */
  entries: Record<string, string>;
}

const indexChains = new Map<string, Promise<unknown>>();

/**
 * Index LRU d'une famille de ressources dynamiques (`index` = nom de la ressource d'index, de CACHE) : ajoute /
 * rafraîchit `resource` et supprime (`removeOwned`) les plus anciennes au-delà de `max`. Ne lève jamais.
 */
export function touchCacheIndex(ownerId: string, index: string, resource: string, max: number): Promise<void> {
  const key = `${ownerId}/${index}`;
  const run = (indexChains.get(key) ?? Promise.resolve()).then(async () => {
    try {
      const env = await readOwned<CacheIndex>(ownerId, index);
      const entries: Record<string, string> =
        env?.value?.entries && typeof env.value.entries === 'object' ? { ...env.value.entries } : {};
      entries[resource] = new Date().toISOString();
      const sorted = Object.entries(entries).sort((a, b) => b[1].localeCompare(a[1]));
      const keep = sorted.slice(0, Math.max(1, max));
      const drop = sorted.slice(Math.max(1, max));
      for (const [r] of drop) await removeOwned(ownerId, r);
      await writeOwned<CacheIndex>(ownerId, index, { entries: Object.fromEntries(keep) });
    } catch {
      // Jamais bloquant : au pire quelques ressources de trop.
    }
  });
  const settled = run.catch(() => undefined);
  indexChains.set(key, settled);
  return settled;
}

/** Entrées valides d'un index LRU lu (ressource → ISO). */
function indexEntries(env: OwnedEnvelope<CacheIndex> | null): Record<string, string> {
  const raw = env?.value?.entries;
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, string> = {};
  Object.entries(raw).forEach(([r, at]) => {
    if (typeof at === 'string') out[r] = at;
  });
  return out;
}

/**
 * D-HL-39 (JP 08/12, avenant A4) — évince les `count` entrées les plus anciennes de l'index LRU `index` (format de
 * `touchCacheIndex`) : `removeOwned` de chaque ressource puis réécriture de l'index, SUR LA MÊME CHAÎNE que
 * `touchCacheIndex` (jamais croisés). Renvoie les ressources retirées. Ne lève jamais.
 */
export function evictFromCacheIndex(
  ownerId: string,
  index: string,
  count: number,
  opts?: { before?: string },
): Promise<string[]> {
  const key = `${ownerId}/${index}`;
  const run = (indexChains.get(key) ?? Promise.resolve()).then(async () => {
    const removed: string[] = [];
    if (count <= 0) return removed;
    try {
      const entries = indexEntries(await readOwned<CacheIndex>(ownerId, index));
      const sorted = Object.entries(entries).sort((a, b) => b[1].localeCompare(a[1]));
      // Étape G (avenant A4, ajout) : `before` (ISO) — seules les entrées touchées AVANT cette date sont évinçables.
      const before = opts?.before;
      const eligible = before ? sorted.filter(([, at]) => at < before).length : sorted.length;
      // `sorted` va du plus récent au plus ancien : les entrées évinçables sont en queue.
      const n = Math.min(count, eligible);
      if (n === 0) return removed;
      const keep = sorted.slice(0, sorted.length - n);
      for (const [r] of sorted.slice(sorted.length - n)) {
        await removeOwned(ownerId, r);
        removed.push(r);
      }
      await writeOwned<CacheIndex>(ownerId, index, { entries: Object.fromEntries(keep) });
    } catch {
      // Jamais bloquant : l'éviction reprendra au prochain calcul du budget.
    }
    return removed;
  });
  indexChains.set(
    key,
    run.catch(() => undefined),
  );
  return run.catch(() => [] as string[]);
}

/**
 * Avenant A5 (JP 08/12, OFF-6 étape F, contrat 06 §14.F) — retire de l'index LRU `index` les entrées dont la ressource
 * vérifie `predicate` (`removeOwned` de chacune puis réécriture de l'index), SUR LA MÊME CHAÎNE que `touchCacheIndex`
 * (une inscription concurrente n'est jamais perdue). Renvoie les ressources retirées. Ne lève jamais.
 */
export function removeFromCacheIndex(
  ownerId: string,
  index: string,
  predicate: (resource: string) => boolean,
): Promise<string[]> {
  const key = `${ownerId}/${index}`;
  const run = (indexChains.get(key) ?? Promise.resolve()).then(async () => {
    const removed: string[] = [];
    try {
      const entries = indexEntries(await readOwned<CacheIndex>(ownerId, index));
      const keep: Record<string, string> = {};
      for (const [r, at] of Object.entries(entries)) {
        if (predicate(r)) {
          await removeOwned(ownerId, r);
          removed.push(r);
        } else keep[r] = at;
      }
      if (removed.length > 0) await writeOwned<CacheIndex>(ownerId, index, { entries: keep });
    } catch {
      // Jamais bloquant.
    }
    return removed;
  });
  indexChains.set(
    key,
    run.catch(() => undefined),
  );
  return run.catch(() => [] as string[]);
}

/** D-HL-39 (JP 08/12, avenant A4) — lecture seule d'un index LRU : [ressource, dernier usage ISO][], du plus récent au plus ancien ([] si absent). */
export function readCacheIndex(ownerId: string, index: string): Promise<[string, string][]> {
  const key = `${ownerId}/${index}`;
  const run = (indexChains.get(key) ?? Promise.resolve()).then(async () => {
    try {
      const entries = indexEntries(await readOwned<CacheIndex>(ownerId, index));
      return Object.entries(entries).sort((a, b) => b[1].localeCompare(a[1]));
    } catch {
      return [] as [string, string][];
    }
  });
  indexChains.set(
    key,
    run.catch(() => undefined),
  );
  return run.catch(() => [] as [string, string][]);
}

// ─── Magasin local d'un lot ───────────────────────────────────────────────────────────────────

export interface LocalStore<T> {
  load(ownerId: string): Promise<void>;
  release(): void;
  get(): { ownerId: string | null; value: T };
  update(mutator: (value: T) => T): Promise<boolean>;
  /**
   * D-HL-31 (JP 07/12, avenant A3) : comme `update`, mais si le disque refuse l'écriture la mutation est ANNULÉE
   * (mémoire remise à l'état précédent) et `false` est renvoyé. Réservé aux saisies des écrans : l'écran garde la
   * saisie et dit « Échec de l'enregistrement », rien n'est mis en file sans copie sur le disque (RG-HL-52).
   */
  commit(mutator: (value: T) => T): Promise<boolean>;
  /** Charge le magasin pour `ownerId` s'il ne l'est pas (gestionnaires de file) ; vrai s'il l'est ensuite. */
  ensureLoaded(ownerId: string): Promise<boolean>;
  subscribe(listener: () => void): () => void;
  use(): { ownerId: string | null; value: T };
}

/**
 * Magasin local d'un lot (ressource d'ÉCRITURE), sur le modèle de `studyLocal` : mémoire + `writeOwned`, mutations
 * sérialisées, `useSyncExternalStore`. `update` renvoie le booléen de `writeOwned` (false = disque plein, valeur
 * gardée en mémoire ; false aussi sans compte chargé, rien n'est alors modifié).
 */
export function createLocalStore<T>(resource: string, empty: () => T, isValid: (v: unknown) => v is T): LocalStore<T> {
  let state: { ownerId: string | null; value: T } = { ownerId: null, value: empty() };
  let generation = 0;
  let chain: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();
  const publish = (next: { ownerId: string | null; value: T }) => {
    state = next;
    listeners.forEach((l) => l());
  };
  function serial<R>(task: () => Promise<R>): Promise<R> {
    const run = chain.then(task, task);
    chain = run.catch(() => undefined);
    return run;
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const get = () => state;
  return {
    load(ownerId) {
      const myGen = ++generation;
      return serial(async () => {
        if (myGen !== generation) return;
        if (state.ownerId === ownerId) return;
        // D-HL-30 (JP 07/12, avenant A3) : une PANNE de lecture n'est pas un magasin vide — le magasin reste non chargé
        // (les gestionnaires répondent `retry`, `ensureLoaded` retentera), jamais publié vide puis réécrit (RG-HL-51).
        let env: OwnedEnvelope<unknown> | null = null;
        try {
          env = await readOwnedStrict<unknown>(ownerId, resource);
        } catch {
          return;
        }
        if (myGen !== generation) return;
        const value = env && isValid(env.value) ? (env.value as T) : empty();
        publish({ ownerId, value });
      });
    },
    async ensureLoaded(ownerId) {
      if (state.ownerId === ownerId) return true;
      if (state.ownerId !== null) return false; // autre compte chargé : jamais mélangé
      await this.load(ownerId);
      return state.ownerId === ownerId;
    },
    release() {
      generation += 1;
      publish({ ownerId: null, value: empty() });
    },
    get,
    update(mutator) {
      const myGen = generation;
      return serial(async () => {
        const ownerId = state.ownerId;
        if (!ownerId || myGen !== generation) return false;
        const next = mutator(state.value);
        if (next === state.value) return true;
        publish({ ownerId, value: next });
        return writeOwned<T>(ownerId, resource, next);
      });
    },
    commit(mutator) {
      const myGen = generation;
      return serial(async () => {
        const ownerId = state.ownerId;
        if (!ownerId || myGen !== generation) return false;
        const prev = state.value;
        const next = mutator(prev);
        if (next === prev) return true;
        publish({ ownerId, value: next });
        if (await writeOwned<T>(ownerId, resource, next)) return true;
        // Disque plein : annulée en mémoire (sérialisé : aucune autre mutation n'a pu s'intercaler).
        if (myGen === generation && state.ownerId === ownerId && state.value === next) {
          publish({ ownerId, value: prev });
          await writeOwned<T>(ownerId, resource, prev); // remet aussi le cache mémoire de l'ownedStore
        }
        return false;
      });
    },
    subscribe,
    use() {
      return useSyncExternalStore(subscribe, get, get);
    },
  };
}

// ─── Espaces de traduction des refus ──────────────────────────────────────────────────────────

const namespaces: { prefix: string; codes: Set<string> }[] = [];

/** Espace de traduction des refus d'un lot (utilisé par `utils/offlineErrors`). */
export function registerFailureNamespace(prefix: string, codes: readonly string[]): void {
  namespaces.push({ prefix, codes: new Set(codes) });
}

/** Clé de traduction d'un code dans un espace enregistré, dans l'ordre d'enregistrement ; null sinon. */
export function failureNamespaceKey(code: string): string | null {
  for (const ns of namespaces) if (ns.codes.has(code)) return `${ns.prefix}.${code}`;
  return null;
}
