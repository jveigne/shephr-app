import { Platform } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import type { PublicDocument } from '@/services/documentsApi';
import { isOfflineOwnerActive, readOwned, readOwnedStrict, writeOwned } from '@/services/offline/ownedStore';

/**
 * D-DOC-13 / RG-DOC-08 (plan 18/10, §6.3) — mémoire des documents LUS sur cet appareil, pour la
 * relecture HORS LIGNE.
 *
 * <p>Le PDF complet est mis en cache disque par `react-native-pdf` sous le nom
 * `${slug}-v${version}.pdf` (contrat §5.1) ; ce module garde, à côté, les métadonnées publiques
 * (`PublicDocument` : titre, pages, version) et la DERNIÈRE version complète effectivement chargée.
 * Hors ligne, l'écran repart de là : métadonnées connues + version complète en cache = lecture
 * sans réseau, sans rappeler `/file` (contrat §5.1). En ligne, une version serveur plus récente
 * change le nom de fichier : l'ancien cache n'est plus lu (« l'app invalide son cache par
 * version »).
 *
 * <p>Rien de personnel n'y figure : les métadonnées sont publiques (§4.1). L'accès au texte complet
 * reste gaté par `isAttachedAccount(me)` à la relecture — `me` venant lui-même du dernier profil
 * connu (`services/sessionCache`) quand le réseau manque.
 *
 * <p>D-HL-27 (JP 07/12, lot OFF-5, contrat 07_12_2026/04 §8.3) : la mémoire est rangée PAR COMPTE (ressource
 * `documents.read` de l'`ownedStore`, purgée avec le compte) — l'ancienne clé d'appareil `shephr.documents.read.v1` est
 * abandonnée (supprimée à la première prise de possession, `services/offline/documents.ts`). Plafond des PDF gardés :
 * 50 documents et 150 Mo (les plus anciens perdent leur version complète et leur fichier est supprimé). Sans compte
 * (visiteur du lien), rien n'est mémorisé : un visiteur ne lit jamais le PDF complet.
 *
 * <p>D-HL-33 (JP 08/12, lot OFF-6, contrat 07_12_2026/06 §4.6) : PDF gardés COMME AVANT (rien de ce qui précède ne
 * change, aucun préchargement). Ajouts seulement : (a) les PDF gardés entrent dans le budget de stockage adaptatif
 * (`services/offline/storageBudget`) et sont évincés EN PREMIER, les plus anciens d'abord (`evictOldestFullPdfs`),
 * jamais celui ouvert dans le lecteur (`openReaderSlug`) ; (b) la purge des orphelins supprime aussi les anciennes
 * versions `{slug}-v{n}.pdf` et les aperçus `{sha1}.pdf` laissés par `react-native-pdf` ; (c) une entrée évincée pour
 * l'espace porte `evictedForSpace` (message propre dans le lecteur hors ligne).
 */

export const DOCUMENTS_READ = 'documents.read';
/** D-HL-27 : au plus 50 PDF complets gardés… */
const MAX_FULL = 50;
/** … et 150 Mo. */
const MAX_FULL_BYTES = 150 * 1024 * 1024;
/** Borne du nombre de documents mémorisés (métadonnées), comme avant. */
const MAX_ENTRIES = 50;

/** Nom d'un PDF complet du cache disque (`${slug}-v${version}.pdf`) — reconnu pour la purge des orphelins. */
export const FULL_CACHE_FILE = /^[A-Za-z0-9_-]{4,64}-v\d{1,6}\.pdf$/;
/**
 * D-HL-33 (JP 08/12) : aperçu écrit par `react-native-pdf` pour une source `cache: false` (`SHA1(uri).pdf`), jamais
 * relu (l'URL signée change à chaque ouverture) — supprimé par la purge des orphelins.
 */
export const PREVIEW_CACHE_FILE = /^[0-9a-f]{40}\.pdf$/;
/**
 * D-HL-33 (JP 08/12, étape F) : fichier temporaire d'un téléchargement interrompu de `react-native-pdf`
 * (`{cacheFile}.tmp`, application tuée ou téléphone éteint pendant le téléchargement) — PDF complet ou aperçu. Jamais
 * relu (l'URL signée d'un aperçu change à chaque ouverture) : purgé comme les orphelins.
 */
const FULL_TMP_FILE = /^[A-Za-z0-9_-]{4,64}-v\d{1,6}\.pdf\.tmp$/;
const PREVIEW_TMP_FILE = /^[0-9a-f]{40}\.pdf\.tmp$/;
/** D-HL-33 (JP 08/12) : un fichier modifié il y a moins de 10 min est peut-être en cours de téléchargement — gardé. */
const ORPHAN_MIN_AGE_MS = 10 * 60_000;
/** Sous-dossier des copies nommées des partages (`documentsApi.shareDocumentPdf`), vidé par « Libérer l'espace ». */
const SHARE_DIR = 'documents-share';

/** D-HL-33 (JP 08/12) : slug du document affiché par le lecteur (`app/d/[slug]`), jamais évincé ni purgé. */
let readerSlug: string | null = null;

export function setOpenReaderSlug(slug: string | null): void {
  readerSlug = slug;
}

/**
 * D-HL-33 (JP 08/12, étape G) : fermeture du lecteur `slug` — ne remet à null que si c'est encore lui le document
 * protégé (deux lecteurs empilés : fermer le second ne retire pas la protection du premier… qui la reprend à son
 * retour au premier plan, voir `app/d/[slug]`).
 */
export function clearOpenReaderSlug(slug: string): void {
  if (readerSlug === slug) readerSlug = null;
}

export function openReaderSlug(): string | null {
  return readerSlug;
}

/** Le fichier appartient-il au document ouvert dans le lecteur ? */
function isOpenReaderFile(name: string): boolean {
  return !!readerSlug && name.startsWith(`${readerSlug}-v`);
}

export interface ReadDocumentEntry {
  doc: PublicDocument;
  /** Version du PDF complet chargée avec succès sur cet appareil ; null = jamais en entier. */
  fullVersion: number | null;
  at: number;
  /** D-HL-33 (JP 08/12) : taille du PDF complet gardé (octets), posée par `markFullyCached` ; absente des anciennes entrées. */
  bytes?: number;
  /** D-HL-33 (JP 08/12) : version complète retirée par le budget de stockage (remis à false par `markFullyCached`). */
  evictedForSpace?: boolean;
}

export type ReadDocumentStore = Record<string, ReadDocumentEntry>;

/** Écritures sérialisées (lecture-modification-écriture). */
let chain: Promise<unknown> = Promise.resolve();
function serial(task: () => Promise<void>): Promise<void> {
  const run = chain.then(task, task);
  chain = run.catch(() => undefined);
  return run.catch(() => undefined);
}

function isStore(v: unknown): v is ReadDocumentStore {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export async function readDocumentStore(ownerId: string): Promise<ReadDocumentStore> {
  const env = await readOwned<ReadDocumentStore>(ownerId, DOCUMENTS_READ);
  return env && isStore(env.value) ? env.value : {};
}

/** Nom du fichier du cache disque du PDF complet (contrat §5.1 : `${slug}-v${version}`). */
export function fullCacheFileName(slug: string, version: number): string {
  return `${slug}-v${version}.pdf`;
}

/** Fichier du cache disque de `react-native-pdf` (`CacheDir` = `Paths.cache`) ; null sur Expo web. */
function cacheFile(name: string): File | null {
  if (Platform.OS === 'web') return null;
  try {
    return new File(Paths.cache, name);
  } catch {
    return null;
  }
}

function fileSize(name: string): number {
  try {
    const f = cacheFile(name);
    return f && f.exists ? f.size : 0;
  } catch {
    return 0;
  }
}

function deleteFile(name: string): void {
  try {
    const f = cacheFile(name);
    if (f?.exists) f.delete();
  } catch {
    // Fichier déjà parti ou disque indisponible : rien à faire.
  }
}

/**
 * D-HL-27 — au-delà de 50 PDF complets ou de 150 Mo, les plus anciens perdent leur version complète et leur fichier est
 * supprimé (D4).
 */
function applyCap(store: ReadDocumentStore): ReadDocumentStore {
  const full = Object.entries(store)
    .filter(([, e]) => e.fullVersion != null)
    .sort((a, b) => b[1].at - a[1].at);
  let count = 0;
  let bytes = 0;
  const out = { ...store };
  for (const [slug, e] of full) {
    const name = fullCacheFileName(slug, e.fullVersion!);
    const size = fileSize(name);
    if (count + 1 > MAX_FULL || bytes + size > MAX_FULL_BYTES) {
      deleteFile(name);
      out[slug] = { ...e, fullVersion: null };
      continue;
    }
    count += 1;
    bytes += size;
  }
  return out;
}

async function writeStore(ownerId: string, store: ReadDocumentStore): Promise<boolean> {
  // Métadonnées : les plus récentes gardées ; un document oublié perd aussi son fichier.
  const sorted = Object.entries(store).sort((a, b) => b[1].at - a[1].at);
  sorted.slice(MAX_ENTRIES).forEach(([slug, e]) => {
    if (e.fullVersion != null) deleteFile(fullCacheFileName(slug, e.fullVersion));
  });
  return writeOwned(ownerId, DOCUMENTS_READ, applyCap(Object.fromEntries(sorted.slice(0, MAX_ENTRIES))));
}

function isLegacyEntry(e: unknown): e is ReadDocumentEntry {
  const v = e as ReadDocumentEntry | null;
  return (
    !!v &&
    typeof v === 'object' &&
    !!v.doc &&
    typeof v.doc.slug === 'string' &&
    typeof v.at === 'number' &&
    (v.fullVersion === null || typeof v.fullVersion === 'number')
  );
}

/**
 * D-HL-43 (JP 08/12 : « il faut garder sur le téléphone comme avant ») — REPRISE de l'ancienne mémoire d'appareil
 * `shephr.documents.read.v1` (D-DOC-13, lot du 18/10) dans la mémoire `documents.read` du compte, à la première prise de
 * possession après la mise à jour. Sans elle, `purgeOrphanPdfs` voyait tous les PDF déjà lus comme orphelins et les
 * supprimait (constat de vérification OFF-6). L'appelant ne la fait que pour le compte de la session d'avant la mise à
 * jour (même jeton, `sessionCache`) : jamais pour un autre compte. Les entrées déjà connues du compte gagnent si elles
 * sont plus récentes. Renvoie `true` si l'écriture a réussi (l'ancienne clé ne doit être retirée qu'alors).
 */
export function adoptLegacyReadStore(ownerId: string, legacy: unknown): Promise<boolean> {
  let ok = false;
  return serial(async () => {
    if (!isStore(legacy)) {
      ok = true;
      return;
    }
    const current = await readDocumentStore(ownerId);
    const merged: ReadDocumentStore = { ...current };
    for (const [slug, e] of Object.entries(legacy)) {
      if (!isLegacyEntry(e) || e.doc.slug !== slug) continue;
      const mine = merged[slug];
      if (!mine || mine.at < e.at) merged[slug] = { doc: e.doc, fullVersion: e.fullVersion, at: e.at };
    }
    ok = await writeStore(ownerId, merged);
  }).then(() => ok);
}

export async function getReadDocument(ownerId: string | null, slug: string): Promise<ReadDocumentEntry | null> {
  if (!ownerId) return null;
  await chain;
  const store = await readDocumentStore(ownerId);
  return store[slug] ?? null;
}

/** Métadonnées fraîches : la version complète en cache n'est gardée que si elle est la même. */
export function rememberDocument(ownerId: string | null, doc: PublicDocument): Promise<void> {
  if (!ownerId) return Promise.resolve();
  return serial(async () => {
    const store = await readDocumentStore(ownerId);
    const prev = store[doc.slug];
    if (prev?.fullVersion != null && prev.fullVersion !== doc.version) {
      // Nouvelle version publiée : l'ancien fichier ne sera plus lu.
      deleteFile(fullCacheFileName(doc.slug, prev.fullVersion));
    }
    const keepFull = prev?.fullVersion === doc.version;
    store[doc.slug] = {
      doc,
      fullVersion: keepFull ? prev.fullVersion : null,
      at: Date.now(),
      ...(keepFull && prev?.bytes != null ? { bytes: prev.bytes } : {}),
      // D-HL-33 : la marque « retiré pour l'espace » suit la même version (message propre hors ligne).
      ...(!keepFull && prev?.evictedForSpace && prev.doc.version === doc.version ? { evictedForSpace: true } : {}),
    };
    await writeStore(ownerId, store);
  });
}

/** Le PDF complet de `version` vient d'être chargé (donc écrit dans le cache disque). */
export function markFullyCached(ownerId: string | null, slug: string, version: number): Promise<void> {
  if (!ownerId) return Promise.resolve();
  return serial(async () => {
    const store = await readDocumentStore(ownerId);
    const prev = store[slug];
    if (!prev || prev.doc.version !== version) return;
    // D-HL-33 (JP 08/12) : taille gardée pour le budget ; la marque d'éviction tombe.
    const bytes = fileSize(fullCacheFileName(slug, version));
    store[slug] = { ...prev, fullVersion: version, at: Date.now(), evictedForSpace: false, ...(bytes > 0 ? { bytes } : {}) };
    await writeStore(ownerId, store);
  });
}

/** Le cache disque a disparu (système qui purge `CacheDir`) : on ne le promet plus. */
export function forgetFullCache(ownerId: string | null, slug: string): Promise<void> {
  if (!ownerId) return Promise.resolve();
  return serial(async () => {
    const store = await readDocumentStore(ownerId);
    const prev = store[slug];
    if (!prev) return;
    store[slug] = { ...prev, fullVersion: null };
    await writeStore(ownerId, store);
  });
}

/** Âge (ms) depuis la dernière modification ; Infinity si inconnu. */
function ageMs(f: File): number {
  try {
    const m = f.lastModified ?? f.modificationTime;
    return typeof m === 'number' && Number.isFinite(m) ? Date.now() - m : Infinity;
  } catch {
    return Infinity;
  }
}

/**
 * D-HL-27 / D3 — purge des PDF ORPHELINS : fichiers du cache dont le nom est celui d'un PDF complet et qui ne figurent
 * pas (version comprise) dans la mémoire du propriétaire. Un autre compte ne relit jamais le PDF complet d'un autre.
 * D-HL-33 (JP 08/12) : + les anciennes versions `{slug}-v{n}.pdf` (comprises dans « absent de la mémoire ») et les
 * aperçus `{sha1}.pdf` ; jamais le fichier du document ouvert, jamais un fichier modifié il y a moins de 10 min
 * (téléchargement en cours). Expo web : sans objet. Ne lève jamais.
 */
export function purgeOrphanPdfs(ownerId: string): Promise<void> {
  return serial(async () => {
    if (Platform.OS === 'web') return;
    // D-HL-33 (JP 08/12, étape G, contrat 06 §14.G) : « garder comme avant » — la mémoire est lue STRICTEMENT et
    // seulement pour un propriétaire actif. Session suspendue (reconnexion en cours), autre compte ou panne de lecture
    // : la mémoire n'est pas connue, AUCUN fichier n'est supprimé (sinon tous les PDF lus passeraient pour orphelins).
    if (!isOfflineOwnerActive(ownerId)) return;
    let store: ReadDocumentStore;
    try {
      const env = await readOwnedStrict<ReadDocumentStore>(ownerId, DOCUMENTS_READ);
      store = env && isStore(env.value) ? env.value : {};
    } catch {
      return;
    }
    // Suspendue pendant la lecture : la valeur lue peut être un `null` de suspension.
    if (!isOfflineOwnerActive(ownerId)) return;
    const kept = new Set(
      Object.entries(store)
        .filter(([, e]) => e.fullVersion != null)
        .map(([slug, e]) => fullCacheFileName(slug, e.fullVersion!)),
    );
    try {
      const dir = new Directory(Paths.cache);
      if (!dir.exists) return;
      for (const entry of dir.list()) {
        if (!(entry instanceof File)) continue;
        const orphanFull = FULL_CACHE_FILE.test(entry.name) && !kept.has(entry.name);
        const preview = PREVIEW_CACHE_FILE.test(entry.name) || PREVIEW_TMP_FILE.test(entry.name);
        const tmpFull = FULL_TMP_FILE.test(entry.name);
        if (!orphanFull && !preview && !tmpFull) continue;
        if (isOpenReaderFile(entry.name) || ageMs(entry) < ORPHAN_MIN_AGE_MS) continue;
        // D-HL-33 (JP 08/12, étape F) : le nom d'un aperçu (`SHA1(uri).pdf`) ne dit pas son document — tant qu'un
        // document est ouvert dans le lecteur, aucun aperçu n'est supprimé (celui affiché pourrait l'être).
        if (preview && readerSlug) continue;
        try {
          entry.delete();
        } catch {
          // suivant
        }
      }
    } catch {
      // Disque indisponible : retenté à la prochaine prise de possession.
    }
  });
}

/** Taille effective d'une entrée gardée (champ `bytes`, sinon taille du fichier). */
function entryBytes(slug: string, e: ReadDocumentEntry): number {
  if (e.fullVersion == null) return 0;
  if (typeof e.bytes === 'number' && e.bytes > 0) return e.bytes;
  return fileSize(fullCacheFileName(slug, e.fullVersion));
}

/** D-HL-34 (JP 08/12) : poids et nombre des PDF complets gardés (confort, niveau 1 de D-HL-35). Ne lève jamais. */
export async function pdfComfortUsage(ownerId: string): Promise<{ bytes: number; count: number }> {
  if (Platform.OS === 'web') return { bytes: 0, count: 0 };
  try {
    await chain;
    const store = await readDocumentStore(ownerId);
    let bytes = 0;
    let count = 0;
    Object.entries(store).forEach(([slug, e]) => {
      if (e.fullVersion == null) return;
      count += 1;
      bytes += entryBytes(slug, e);
    });
    return { bytes, count };
  } catch {
    return { bytes: 0, count: 0 };
  }
}

/**
 * D-HL-35 (JP 08/12) : évince les PDF complets gardés, du plus anciennement lu (`at`) au plus récent, jusqu'à `bytes`
 * octets : l'entrée garde ses métadonnées, perd `fullVersion` (`evictedForSpace = true`) et son fichier est supprimé.
 * Jamais `skipSlug` (document ouvert). Renvoie les octets libérés. Ne lève jamais.
 */
export async function evictOldestFullPdfs(
  ownerId: string,
  bytes: number,
  opts?: { skipSlug?: string | null },
): Promise<number> {
  if (Platform.OS === 'web' || bytes <= 0) return 0;
  let freed = 0;
  await serial(async () => {
    // D-HL-33 (étape G) : jamais d'éviction pour une session suspendue ou un autre compte.
    if (!isOfflineOwnerActive(ownerId)) return;
    const store = await readDocumentStore(ownerId);
    const full = Object.entries(store)
      .filter(([slug, e]) => e.fullVersion != null && slug !== opts?.skipSlug)
      .sort((a, b) => a[1].at - b[1].at);
    if (full.length === 0) return;
    const out = { ...store };
    for (const [slug, e] of full) {
      if (freed >= bytes) break;
      freed += entryBytes(slug, e);
      deleteFile(fullCacheFileName(slug, e.fullVersion!));
      out[slug] = { ...e, fullVersion: null, evictedForSpace: true };
      delete out[slug].bytes;
    }
    await writeOwned(ownerId, DOCUMENTS_READ, out);
  });
  return freed;
}

/**
 * D-HL-36 (JP 08/12) — « Libérer l'espace » : tous les PDF complets gardés (sauf celui ouvert dans le lecteur), les
 * fichiers orphelins et aperçus, et le dossier `documents-share`. Les métadonnées restent (liste « déjà lus »).
 * Renvoie les octets libérés (PDF gardés). Ne lève jamais.
 */
export async function forgetAllFullPdfs(ownerId: string): Promise<number> {
  if (Platform.OS === 'web') return 0;
  const freed = await evictOldestFullPdfs(ownerId, Number.MAX_SAFE_INTEGER, { skipSlug: readerSlug });
  await purgeOrphanPdfs(ownerId);
  try {
    const share = new Directory(Paths.cache, SHARE_DIR);
    if (share.exists) {
      // Un partage en cours (copie de moins de 10 min) n'est pas interrompu.
      const busy = share.list().some((f) => f instanceof File && ageMs(f) < ORPHAN_MIN_AGE_MS);
      if (!busy) share.delete();
    }
  } catch {
    // Sans effet : le dossier est vidé au prochain partage.
  }
  return freed;
}

/** Slugs lisibles hors ligne (PDF complet gardé), pour l'espace Documents. */
export function offlineReadableSlugs(store: ReadDocumentStore): Set<string> {
  return new Set(
    Object.entries(store)
      .filter(([, e]) => e.fullVersion != null && e.fullVersion === e.doc.version)
      .map(([slug]) => slug),
  );
}
