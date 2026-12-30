import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';

/**
 * D-HL-11 (JP 07/12, chantier « hors-ligne total », lot OFF-0) — STOCKAGE HORS LIGNE PAR COMPTE (contrat
 * 07_12_2026/02 §3.2).
 *
 * <p>Pourquoi des fichiers et pas AsyncStorage : sur Android une entrée AsyncStorage dépasse difficilement ~2 Mo
 * (CursorWindow) et le total plafonne vers 6 Mo ; le paquet de l'étude (toutes leçons × toutes langues, corrigés
 * compris — D-HL-02 / D-HL-04) n'y tiendrait pas. Chaque ressource est donc un fichier JSON
 * `Paths.document/shephr-offline/v1/{ownerId}/{resource}.json` (nouvelle API `expo-file-system` — JAMAIS les anciennes
 * fonctions importées de la racine, qui lèvent à l'exécution). Sur Expo web, où le module ne fonctionne pas, repli
 * sur `localStorage` (`shephr.off.v1.{ownerId}.{resource}`).
 *
 * <p>Garanties (§3.2.4) :
 * <ul>
 *   <li>mémoire d'abord : une enveloppe lue ou écrite est servie ensuite sans toucher au disque ;</li>
 *   <li>écritures SÉRIALISÉES par ressource (une chaîne de promesses par `{ownerId}/{resource}`) ;</li>
 *   <li>écriture atomique (natif) : `.tmp`, suppression de l'ancien, déplacement ; à la lecture, un `.tmp` orphelin
 *       (arrêt entre les deux dernières étapes) est relu ;</li>
 *   <li>jamais de levée vers l'appelant pour une erreur de disque : lecture `null`, écriture `false` (la valeur reste
 *       en mémoire pour la session) ;</li>
 *   <li>RG-HL-31 : aucune fuite entre comptes. Toute donnée est rangée sous l'id du compte ; la prise de possession
 *       par un AUTRE compte purge les CACHES des autres ({@link claimOfflineOwner}) mais GARDE leurs ressources
 *       d'écriture et `meta` (JP 29/12, contrat 29_12_2026/02 §10.3 : deux personnes sur un téléphone, rien n'est
 *       perdu) ; une lecture ou une écriture pour un compte qui n'est pas le propriétaire courant est refusée
 *       (null / false) : ces saisies ne sont ni lues, ni comptées, ni envoyées par un autre.</li>
 * </ul>
 */

export const OFFLINE_SCHEMA = 1;

export interface OwnedEnvelope<T> {
  /** {@link OFFLINE_SCHEMA} ; une autre valeur = ressource illisible (null). */
  schema: number;
  /** Doit être égal au propriétaire demandé, sinon null. */
  ownerId: string;
  /** ISO, horloge du téléphone. */
  savedAt: string;
  /** ETag serveur (contenu de l'étude), sinon null. */
  etag: string | null;
  value: T;
}

/**
 * Ressources d'ÉCRITURE : gardées à la déconnexion (D-HL-12 : la file et les saisies partent à la prochaine connexion
 * du MÊME compte) ET quand un autre compte prend possession du téléphone (JP 29/12, §10.3). Seule la suppression du
 * compte ({@link purgeOwnerCompletely}) les efface.
 */
// D-HL-15 (JP 07/12, avenant A1) : + magasins locaux des lots OFF-2..5.
export const WRITE_RESOURCES: readonly string[] = [
  'outbox',
  'study.local',
  'events.local',
  'assembly.local',
  'goals.local',
  'care.local',
  'teaching.local',
];

/** Ressource de l'orchestrateur (`lastFullSyncAt`, `lastTaskRunAt`), gardée elle aussi à la déconnexion (§3.2.3). */
export const META_RESOURCE = 'meta';

const RESOURCE_NAME = /^[a-z0-9][a-z0-9.-]{0,63}$/;
/** Un id de compte sert de nom de dossier : rien qui puisse sortir de `shephr-offline/v1/`. */
const OWNER_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const IS_WEB = Platform.OS === 'web';
const WEB_PREFIX = 'shephr.off.v1.';
const WEB_OWNER_KEY = 'shephr.off.v1.owner';

/**
 * Anciennes clés AsyncStorage liées à un compte et jamais purgées jusqu'ici (§3.2.5) : le segment qui suit le préfixe
 * est l'id du compte.
 */
const LEGACY_ACCOUNT_PREFIXES = [
  'shephr.studyDraft.v1.',
  'shephr.teaching.v1.',
  'shephr.teaching.pending.v1.',
  'shephr.study.leaderUnit.v1.',
];

/**
 * JP 29/12 (contrat 29_12_2026/02 §10.3) — parmi elles, des SAISIES d'avant le socle, pas encore migrées : gardées pour
 * leur compte, comme les ressources d'écriture.
 */
const LEGACY_WRITE_PREFIXES = ['shephr.studyDraft.v1.', 'shephr.teaching.pending.v1.'];
/** Ancienne file des déclarations d'action (lot E6), un seul propriétaire à la fois (`ownerId` dans la valeur). */
const LEGACY_EVENT_QUEUE = 'shephr.eventQueue.v1';

function assertResource(resource: string) {
  if (!RESOURCE_NAME.test(resource)) throw new Error('OFFLINE_RESOURCE_NAME');
}

const memKey = (ownerId: string, resource: string) => `${ownerId}/${resource}`;

// ─── État du module ───────────────────────────────────────────────────────────────────────────

/** Enveloppes connues : `null` = connue absente (évite de relire le disque). */
const memory = new Map<string, OwnedEnvelope<unknown> | null>();
/** Une chaîne de promesses par ressource : lectures-écritures jamais croisées. */
const chains = new Map<string, Promise<unknown>>();
/** Propriétaire courant (dernier claim réussi), null avant le premier. */
let owner: string | null = null;
/**
 * Vrai entre une libération de session ({@link forgetOfflineMemory}) et la prise de possession suivante : lectures et
 * écritures sont refusées (une revalidation partie avant la déconnexion ne recrée pas un cache juste purgé) ; seules
 * les suppressions passent.
 */
let suspended = false;
/** Chaîne des prises de possession : deux claims ne se croisent jamais. */
let claimChain: Promise<unknown> = Promise.resolve();

type OwnedListener = (ownerId: string, resource: string) => void;
const listeners = new Set<OwnedListener>();

function serialFor<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = chains.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const settled = run.catch(() => undefined);
  chains.set(key, settled);
  // Libère la Map quand plus rien n'attend derrière.
  void settled.then(() => {
    if (chains.get(key) === settled) chains.delete(key);
  });
  return run;
}

function notify(ownerId: string, resource: string) {
  listeners.forEach((l) => {
    try {
      l(ownerId, resource);
    } catch {
      // Un écouteur fautif ne doit jamais casser une écriture.
    }
  });
}

/**
 * Prévenu après chaque écriture ou suppression d'une ressource (ex. `useOfflineResource`, `useStudyPackage` : un
 * écran se met à jour quand l'orchestrateur réécrit la donnée qu'il affiche).
 */
export function subscribeOwned(listener: OwnedListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Accès refusé pour un compte qui n'est pas le propriétaire courant (RG-HL-31). */
function foreignOwner(ownerId: string): boolean {
  return !OWNER_ID.test(ownerId) || (owner !== null && owner !== ownerId);
}

/** Lecture ou écriture refusée : autre compte, ou session libérée pas encore reprise. */
function blocked(ownerId: string): boolean {
  return suspended || foreignOwner(ownerId);
}

// ─── Disque : natif ───────────────────────────────────────────────────────────────────────────

function rootDir(): Directory {
  return new Directory(Paths.document, 'shephr-offline', 'v1');
}

function ownerDir(ownerId: string): Directory {
  return new Directory(rootDir(), ownerId);
}

async function nativeRead(ownerId: string, resource: string): Promise<string | null> {
  const dir = ownerDir(ownerId);
  const file = new File(dir, `${resource}.json`);
  if (file.exists) return file.text();
  const tmp = new File(dir, `${resource}.json.tmp`);
  if (tmp.exists) return tmp.text();
  return null;
}

async function nativeWrite(ownerId: string, resource: string, text: string): Promise<void> {
  const dir = ownerDir(ownerId);
  dir.create({ intermediates: true, idempotent: true });
  const tmp = new File(dir, `${resource}.json.tmp`);
  tmp.create({ overwrite: true, intermediates: true });
  tmp.write(text);
  const target = new File(dir, `${resource}.json`);
  if (target.exists) target.delete();
  await tmp.move(new File(dir, `${resource}.json`));
}

function nativeRemove(ownerId: string, resource: string): void {
  const dir = ownerDir(ownerId);
  for (const name of [`${resource}.json`, `${resource}.json.tmp`]) {
    const f = new File(dir, name);
    if (f.exists) f.delete();
  }
}

function nativeList(ownerId: string): string[] {
  const dir = ownerDir(ownerId);
  if (!dir.exists) return [];
  const names = new Set<string>();
  for (const entry of dir.list()) {
    if (!(entry instanceof File)) continue;
    const m = /^(.+)\.json(\.tmp)?$/.exec(entry.name);
    if (m && RESOURCE_NAME.test(m[1])) names.add(m[1]);
  }
  return [...names];
}

// ─── Disque : web ─────────────────────────────────────────────────────────────────────────────

function webStorage(): Storage | null {
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    return ls ?? null;
  } catch {
    return null;
  }
}

const webKey = (ownerId: string, resource: string) => `${WEB_PREFIX}${ownerId}.${resource}`;

function webKeys(): string[] {
  const ls = webStorage();
  if (!ls) return [];
  const keys: string[] = [];
  for (let i = 0; i < ls.length; i += 1) {
    const k = ls.key(i);
    if (k && k.startsWith(WEB_PREFIX)) keys.push(k);
  }
  return keys;
}

function webList(ownerId: string): string[] {
  const prefix = `${WEB_PREFIX}${ownerId}.`;
  return webKeys()
    .filter((k) => k.startsWith(prefix))
    .map((k) => k.slice(prefix.length))
    .filter((r) => RESOURCE_NAME.test(r));
}

// ─── Lecture / écriture ───────────────────────────────────────────────────────────────────────

function parseEnvelope<T>(raw: string, ownerId: string): OwnedEnvelope<T> | null {
  try {
    const parsed = JSON.parse(raw) as Partial<OwnedEnvelope<T>> | null;
    if (
      parsed &&
      parsed.schema === OFFLINE_SCHEMA &&
      parsed.ownerId === ownerId &&
      typeof parsed.savedAt === 'string' &&
      'value' in parsed
    ) {
      return {
        schema: OFFLINE_SCHEMA,
        ownerId,
        savedAt: parsed.savedAt,
        etag: typeof parsed.etag === 'string' ? parsed.etag : null,
        value: parsed.value as T,
      };
    }
  } catch {
    // JSON invalide : traité ci-dessous comme illisible.
  }
  return null;
}

async function diskRemove(ownerId: string, resource: string): Promise<void> {
  try {
    if (IS_WEB) webStorage()?.removeItem(webKey(ownerId, resource));
    else nativeRemove(ownerId, resource);
  } catch {
    // Disque indisponible : la mémoire dit déjà « absente ».
  }
}

/** Lit une ressource du compte `ownerId`. `null` : absente, illisible, d'un autre compte, ou disque en panne. */
export function readOwned<T>(ownerId: string, resource: string): Promise<OwnedEnvelope<T> | null> {
  return readOwnedImpl<T>(ownerId, resource, false);
}

/** Levée par `readOwnedStrict` quand le disque n'a pas pu être lu (≠ ressource absente). */
export const OFFLINE_DISK_READ = 'OFFLINE_DISK_READ';

/**
 * D-HL-30 (JP 07/12, avenant A3 au socle) : comme `readOwned`, mais une PANNE de lecture du disque LÈVE
 * (`OFFLINE_DISK_READ`) au lieu de valoir `null`. Sert aux magasins d'écriture des lots (`lotKit.createLocalStore`) :
 * un magasin lu « vide » à cause d'une panne ferait répondre `done` aux gestionnaires pour chaque objet « disparu »,
 * puis la prochaine écriture écraserait la copie du disque — perte silencieuse (RG-HL-51).
 */
export function readOwnedStrict<T>(ownerId: string, resource: string): Promise<OwnedEnvelope<T> | null> {
  return readOwnedImpl<T>(ownerId, resource, true);
}

function readOwnedImpl<T>(ownerId: string, resource: string, strict: boolean): Promise<OwnedEnvelope<T> | null> {
  assertResource(resource);
  if (blocked(ownerId)) return Promise.resolve(null);
  const key = memKey(ownerId, resource);
  if (memory.has(key)) return Promise.resolve((memory.get(key) ?? null) as OwnedEnvelope<T> | null);
  return serialFor(key, async () => {
    if (memory.has(key)) return (memory.get(key) ?? null) as OwnedEnvelope<T> | null;
    let raw: string | null = null;
    try {
      raw = IS_WEB ? (webStorage()?.getItem(webKey(ownerId, resource)) ?? null) : await nativeRead(ownerId, resource);
    } catch {
      // Panne de disque : rien n'est mémorisé, une prochaine lecture retentera.
      if (strict) throw new Error(OFFLINE_DISK_READ);
      return null;
    }
    if (raw == null) {
      memory.set(key, null);
      return null;
    }
    const env = parseEnvelope<T>(raw, ownerId);
    if (!env) {
      // Illisible (format, schéma, autre compte) : vaut null et est supprimée (§3.2.4).
      memory.set(key, null);
      await diskRemove(ownerId, resource);
      return null;
    }
    memory.set(key, env as OwnedEnvelope<unknown>);
    return env;
  });
}

/**
 * Écrit une ressource du compte `ownerId`. `false` si le disque a échoué (la valeur reste en mémoire pour la
 * session) ou si `ownerId` n'est pas le propriétaire courant (rien n'est écrit). Lève `OFFLINE_RESOURCE_NAME` pour un
 * nom de ressource invalide (erreur de programmation).
 */
export function writeOwned<T>(ownerId: string, resource: string, value: T, etag?: string | null): Promise<boolean> {
  assertResource(resource);
  if (blocked(ownerId)) return Promise.resolve(false);
  const key = memKey(ownerId, resource);
  return serialFor(key, async () => {
    if (blocked(ownerId)) return false;
    const env: OwnedEnvelope<T> = {
      schema: OFFLINE_SCHEMA,
      ownerId,
      savedAt: new Date().toISOString(),
      etag: etag ?? null,
      value,
    };
    memory.set(key, env as OwnedEnvelope<unknown>);
    let ok = true;
    try {
      const text = JSON.stringify(env);
      if (IS_WEB) {
        const ls = webStorage();
        if (!ls) ok = false;
        else ls.setItem(webKey(ownerId, resource), text);
      } else {
        await nativeWrite(ownerId, resource, text);
      }
    } catch {
      // Quota dépassé (web) ou disque plein : la valeur reste en mémoire pour la session.
      ok = false;
    }
    notify(ownerId, resource);
    return ok;
  });
}

/** Supprime une ressource du compte `ownerId` (mémoire et disque). Ne lève jamais pour une erreur de disque. */
export function removeOwned(ownerId: string, resource: string): Promise<void> {
  assertResource(resource);
  if (foreignOwner(ownerId)) return Promise.resolve();
  const key = memKey(ownerId, resource);
  return serialFor(key, async () => {
    memory.set(key, null);
    await diskRemove(ownerId, resource);
    notify(ownerId, resource);
  });
}

/**
 * Noms des ressources présentes pour `ownerId` (disque et mémoire). Sert au statut (`hasData` : au moins une
 * ressource de CACHE) et à la purge de déconnexion. Ne lève jamais.
 */
export async function listOwnedResources(ownerId: string): Promise<string[]> {
  if (foreignOwner(ownerId)) return [];
  const names = new Set<string>();
  try {
    (IS_WEB ? webList(ownerId) : nativeList(ownerId)).forEach((n) => names.add(n));
  } catch {
    // Disque indisponible : la mémoire seule.
  }
  const prefix = `${ownerId}/`;
  memory.forEach((env, key) => {
    if (!key.startsWith(prefix)) return;
    const name = key.slice(prefix.length);
    if (env) names.add(name);
    else names.delete(name);
  });
  return [...names];
}

/**
 * D-HL-39 (JP 08/12, avenant A4) — poids en octets de chaque ressource du compte (fichier `.json`, ou `.json.tmp`
 * orphelin s'il est seul). Natif : taille du fichier. Expo web : longueur de la valeur `localStorage` × 2 (UTF-16).
 * Compte étranger ou disque indisponible : {} (ne lève jamais). Lecture seule : aucune ressource n'est chargée.
 */
export async function ownedResourceSizes(ownerId: string): Promise<Record<string, number>> {
  const sizes: Record<string, number> = {};
  if (foreignOwner(ownerId)) return sizes;
  try {
    if (IS_WEB) {
      const ls = webStorage();
      const prefix = `${WEB_PREFIX}${ownerId}.`;
      for (const k of webKeys()) {
        if (!k.startsWith(prefix)) continue;
        const r = k.slice(prefix.length);
        if (!RESOURCE_NAME.test(r)) continue;
        sizes[r] = (ls?.getItem(k)?.length ?? 0) * 2;
      }
      return sizes;
    }
    const dir = ownerDir(ownerId);
    if (!dir.exists) return sizes;
    const tmpOnly: Record<string, number> = {};
    for (const entry of dir.list()) {
      if (!(entry instanceof File)) continue;
      const m = /^(.+)\.json(\.tmp)?$/.exec(entry.name);
      if (!m || !RESOURCE_NAME.test(m[1])) continue;
      const size = Number.isFinite(entry.size) ? entry.size : 0;
      if (m[2]) tmpOnly[m[1]] = size;
      else sizes[m[1]] = size;
    }
    Object.entries(tmpOnly).forEach(([r, size]) => {
      if (!(r in sizes)) sizes[r] = size;
    });
  } catch {
    // Disque indisponible : ce qui a été mesuré jusque-là.
  }
  return sizes;
}

/** Ressource de cache (ni d'écriture, ni `meta`) : c'est ce que la déconnexion purge. */
export function isCacheResource(resource: string): boolean {
  return resource !== META_RESOURCE && !WRITE_RESOURCES.includes(resource);
}

// ─── Comptes ──────────────────────────────────────────────────────────────────────────────────

async function readDiskOwner(): Promise<string | null> {
  try {
    if (IS_WEB) return webStorage()?.getItem(WEB_OWNER_KEY) ?? null;
    const file = new File(rootDir(), 'owner.json');
    if (!file.exists) return null;
    const parsed = JSON.parse(await file.text()) as { ownerId?: unknown } | null;
    return typeof parsed?.ownerId === 'string' ? parsed.ownerId : null;
  } catch {
    return null;
  }
}

async function writeDiskOwner(ownerId: string): Promise<void> {
  try {
    if (IS_WEB) {
      webStorage()?.setItem(WEB_OWNER_KEY, ownerId);
      return;
    }
    const root = rootDir();
    root.create({ intermediates: true, idempotent: true });
    const file = new File(root, 'owner.json');
    file.create({ overwrite: true, intermediates: true });
    file.write(JSON.stringify({ ownerId }));
  } catch {
    // Le prochain claim retentera ; la purge, elle, est déjà faite.
  }
}

/** Fichier d'une ressource gardée quand un autre compte prend le téléphone (`.json` ou `.json.tmp` orphelin). */
function isKeptFile(name: string): boolean {
  const m = /^(.+)\.json(\.tmp)?$/.exec(name);
  return !!m && !isCacheResource(m[1]);
}

/** `{ownerId}.{resource}` d'une clé web ; un id de compte ne contient jamais de point. */
function splitWebKey(key: string): { ownerId: string; resource: string } | null {
  const rest = key.slice(WEB_PREFIX.length);
  const dot = rest.indexOf('.');
  return dot > 0 ? { ownerId: rest.slice(0, dot), resource: rest.slice(dot + 1) } : null;
}

/**
 * Supprime les CACHES de tous les autres comptes : fichiers, clés web, mémoire, anciennes clés AsyncStorage. Leurs
 * saisies (ressources d'écriture, `meta`, anciennes saisies) restent sur le disque, pour eux seuls (JP 29/12, §10.3).
 */
async function purgeOthers(ownerId: string): Promise<void> {
  try {
    if (IS_WEB) {
      const ls = webStorage();
      const mine = `${WEB_PREFIX}${ownerId}.`;
      webKeys()
        .filter((k) => {
          if (k === WEB_OWNER_KEY || k.startsWith(mine)) return false;
          const parts = splitWebKey(k);
          return !parts || isCacheResource(parts.resource);
        })
        .forEach((k) => ls?.removeItem(k));
    } else {
      const root = rootDir();
      if (root.exists) {
        for (const entry of root.list()) {
          if (!(entry instanceof Directory) || entry.name === ownerId) continue;
          let kept = false;
          for (const child of entry.list()) {
            if (child instanceof File && isKeptFile(child.name)) kept = true;
            else child.delete();
          }
          if (!kept) entry.delete();
        }
      }
    }
  } catch {
    // Disque indisponible : les lectures restent scopées au propriétaire, rien ne fuit pour autant.
  }
  const mine = `${ownerId}/`;
  [...memory.keys()].filter((k) => !k.startsWith(mine)).forEach((k) => memory.delete(k));
  try {
    const keys = await AsyncStorage.getAllKeys();
    const foreign = keys.filter((k) => {
      const prefix = LEGACY_ACCOUNT_PREFIXES.find((p) => k.startsWith(p));
      if (!prefix || LEGACY_WRITE_PREFIXES.includes(prefix)) return false;
      const segment = k.slice(prefix.length).split('.')[0];
      return segment !== ownerId;
    });
    if (foreign.length > 0) await AsyncStorage.multiRemove(foreign);
  } catch {
    // Retenté au prochain claim d'un autre compte.
  }
}

/**
 * Prise de possession du téléphone par `ownerId` (connexion, restauration de session) — §3.2.5. Même propriétaire :
 * mémorisé, rien d'autre. Sinon (absent ou autre compte) : les caches des autres sont supprimés, leurs saisies gardées
 * (JP 29/12), puis `owner.json` est écrit.
 */
export function claimOfflineOwner(ownerId: string): Promise<void> {
  const run = claimChain.then(async () => {
    if (!OWNER_ID.test(ownerId)) return;
    suspended = false;
    if (owner === ownerId) return;
    const onDisk = await readDiskOwner();
    if (onDisk !== ownerId) {
      // Les écritures d'un ancien propriétaire sont refusées dès maintenant (foreignOwner).
      owner = ownerId;
      await purgeOthers(ownerId);
      await writeDiskOwner(ownerId);
      return;
    }
    owner = ownerId;
  });
  claimChain = run.catch(() => undefined);
  return run.catch(() => undefined);
}

/**
 * Déconnexion : supprime toutes les ressources de `ownerId` SAUF les ressources d'écriture et `meta` (D-HL-12).
 */
export async function purgeOfflineCaches(ownerId: string): Promise<void> {
  const names = await listOwnedResources(ownerId);
  await Promise.all(names.filter(isCacheResource).map((r) => removeOwned(ownerId, r)));
}

function hasUnsent(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const value = (JSON.parse(raw) as { value?: { pending?: unknown } } | null)?.value;
    return Array.isArray(value?.pending) && value.pending.length > 0;
  } catch {
    return false;
  }
}

/**
 * JP 29/12 (contrat 29_12_2026/02 §10.3) — y a-t-il des saisies en attente sur ce téléphone, tous comptes confondus sauf
 * `exceptOwnerId` ? EXISTENCE seulement : ni nombre, ni compte, ni contenu ne sortent d'ici. Ne lève jamais.
 */
export async function hasPendingWritesOnPhone(exceptOwnerId: string | null = null): Promise<boolean> {
  try {
    if (IS_WEB) {
      const ls = webStorage();
      for (const k of webKeys()) {
        const parts = splitWebKey(k);
        if (parts?.resource === 'outbox' && parts.ownerId !== exceptOwnerId && hasUnsent(ls?.getItem(k))) return true;
      }
    } else {
      const root = rootDir();
      if (root.exists) {
        for (const entry of root.list()) {
          if (!(entry instanceof Directory) || entry.name === exceptOwnerId || !OWNER_ID.test(entry.name)) continue;
          if (hasUnsent(await nativeRead(entry.name, 'outbox'))) return true;
        }
      }
    }
  } catch {
    // Disque indisponible : on ne dit rien plutôt que d'alarmer.
  }
  try {
    const raw = await AsyncStorage.getItem(LEGACY_EVENT_QUEUE);
    const legacy = raw ? (JSON.parse(raw) as { ownerId?: unknown; pending?: unknown }) : null;
    if (legacy && legacy.ownerId !== exceptOwnerId && Array.isArray(legacy.pending) && legacy.pending.length > 0) return true;
  } catch {
    // Illisible : comme s'il n'y avait rien.
  }
  return false;
}

/**
 * JP 29/12 (§10.3) — « Supprimer mon compte » : TOUT ce que `ownerId` a laissé sur le téléphone disparaît, saisies
 * comprises (le compte n'existe plus, elles ne partiraient jamais). Les autres comptes ne sont pas touchés. Appelée
 * session libérée ({@link forgetOfflineMemory}). Ne lève jamais.
 */
export async function purgeOwnerCompletely(ownerId: string): Promise<void> {
  if (!OWNER_ID.test(ownerId)) return;
  const prefix = `${ownerId}/`;
  // Une écriture partie avant la libération finit d'abord : elle ne doit pas recréer un fichier après la purge.
  await Promise.all([...chains.entries()].filter(([k]) => k.startsWith(prefix)).map(([, c]) => c));
  [...memory.keys()].filter((k) => k.startsWith(prefix)).forEach((k) => memory.delete(k));
  try {
    if (IS_WEB) {
      const ls = webStorage();
      webKeys()
        .filter((k) => k !== WEB_OWNER_KEY && splitWebKey(k)?.ownerId === ownerId)
        .forEach((k) => ls?.removeItem(k));
    } else {
      const dir = ownerDir(ownerId);
      if (dir.exists) dir.delete();
    }
  } catch {
    // Disque indisponible : rien n'est lisible par un autre compte pour autant.
  }
  try {
    const keys = await AsyncStorage.getAllKeys();
    const gone = keys.filter((k) =>
      LEGACY_ACCOUNT_PREFIXES.some((p) => k.startsWith(p) && k.slice(p.length).split('.')[0] === ownerId),
    );
    const raw = await AsyncStorage.getItem(LEGACY_EVENT_QUEUE);
    if (raw && (JSON.parse(raw) as { ownerId?: unknown } | null)?.ownerId === ownerId) gone.push(LEGACY_EVENT_QUEUE);
    if (gone.length > 0) await AsyncStorage.multiRemove(gone);
  } catch {
    // idem
  }
}

/** Propriétaire courant connu en mémoire (null avant le premier claim). */
export function currentOfflineOwner(): string | null {
  return owner;
}

/**
 * D-HL-39 (JP 08/12, avenant A6 au socle, OFF-6 étape G, contrat 06 §14.G) — vrai si `ownerId` est le propriétaire
 * courant ET que la session n'est pas suspendue (entre `forgetOfflineMemory` et la prise de possession suivante, une
 * lecture vaut `null` : elle ne doit jamais être prise pour un magasin vide par une purge). Ajout seulement.
 */
export function isOfflineOwnerActive(ownerId: string): boolean {
  return owner === ownerId && !blocked(ownerId);
}

/**
 * Oubli de la mémoire (pas du disque) : appelé par `releaseOffline` au changement de session, pour qu'aucune donnée
 * lue sous l'ancienne identité ne reste servie depuis la mémoire.
 */
export function forgetOfflineMemory(): void {
  suspended = true;
  memory.clear();
}
