import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { Paths } from 'expo-file-system';
import {
  currentOfflineOwner,
  isOfflineOwnerActive,
  listOwnedResources,
  ownedResourceSizes,
  readOwned,
  writeOwned,
} from '@/services/offline/ownedStore';
import { evictFromCacheIndex, readCacheIndex } from '@/services/offline/lotKit';
import { getOutboxSnapshot } from '@/services/offline/outbox';
import {
  evictOldestFullPdfs,
  forgetAllFullPdfs,
  openReaderSlug,
  pdfComfortUsage,
  purgeOrphanPdfs,
} from '@/services/documentReadCache';
import {
  TEACHING_MAX_BYTES,
  evictTeachingChapters,
  forgetAllTeachingChapters,
} from '@/services/offline/teachingLocal';

/**
 * D-HL-34 / D-HL-35 / D-HL-36 (JP 08/12, chantier « hors-ligne total », lot OFF-6, contrat 07_12_2026/06 §4) — BUDGET DE
 * STOCKAGE ADAPTATIF. Exigence de JP : un téléphone de faible capacité n'est JAMAIS bloqué ni rempli par le hors-ligne.
 *
 * <p>Deux classes :
 * <ul>
 *   <li><b>essentiel</b>, jamais évincé ni mesuré pour l'éviction : file d'envoi, magasins `*.local`, `meta`, paquet
 *       Bertoua (`study.*`), profil, listes de chaque module, listes de pilotage `lead.*` hors index LRU,
 *       `storage.prefs` ;</li>
 *   <li><b>confort</b>, évincé selon l'espace libre, dans cet ordre (D-HL-35) : 1. PDF gardés (les plus anciennement
 *       lus d'abord, jamais celui ouvert dans le lecteur) ; 2. chapitres d'enseignement (les plus anciens de l'index) ;
 *       3. détails LRU (six index, les plus anciens toutes familles confondues).</li>
 * </ul>
 *
 * <p>Budget confort C = min(P, 10 % × (L + U)) — L : espace libre du téléphone (`Paths.availableDiskSpace`), U : confort
 * déjà occupé (compté dans l'assiette, sinon le budget baisserait à chaque PDF gardé), P = 180 Mo (plafonds
 * existants). L < 500 Mo : plus aucun préchargement de confort ; L < 150 Mo : C = 0. Expo web : L inconnu → C = P,
 * aucune éviction liée à l'espace libre. Ne lève jamais : un disque en panne arrête l'éviction, retentée plus tard.
 */

// ─── Constantes (D-HL-34, JP 08/12 — choix par défaut ajustables, Q21) ────────────────────────

const MB = 1024 * 1024;
/** = D-HL-27 (inchangé). */
export const COMFORT_CAP_PDF = 150 * MB;
/** = TEACHING_MAX_BYTES (inchangé). */
export const COMFORT_CAP_TEACHING = 20 * MB;
/** Détails LRU (estimation haute des index existants). */
export const COMFORT_CAP_DETAILS = 10 * MB;
/** P = 180 Mo. */
export const COMFORT_CAP = COMFORT_CAP_PDF + COMFORT_CAP_TEACHING + COMFORT_CAP_DETAILS;
/** 10 % de (libre + confort occupé). */
export const COMFORT_SHARE = 0.1;
/** Sous ce seuil : aucun préchargement de confort. */
export const FREE_NO_PRELOAD = 500 * MB;
/** Sous ce seuil : C = 0 (seul l'essentiel reste). */
export const FREE_ESSENTIAL_ONLY = 150 * MB;
/** Au plus une mesure automatique par minute. */
export const CHECK_THROTTLE_MS = 60_000;
/** Après « Libérer l'espace » (D-HL-36, Q22). */
export const PRELOAD_PAUSE_MS = 7 * 24 * 3600_000;

/**
 * Index LRU des détails (D-HL-35), recopiés par leur NOM EXACT (sans importer les modules des lots — dont
 * `leadCache` : `LEAD_STATS_INDEX` / `LEAD_DETAILS_INDEX`, contrat §5.1).
 */
export const DETAIL_INDEXES: readonly string[] = [
  'events.details',
  'events.lists',
  'assembly.meetings-idx',
  'care.records-idx',
  'lead.stats-idx',
  'lead.details-idx',
];

/**
 * D-HL-35 (JP 08/12, étape F) : un détail LRU ou un chapitre touché il y a moins de 30 min n'est pas évincé par le
 * budget — c'est peut-être l'écran ouvert (`useOfflineResource` relit la ressource à chaque écriture et se viderait
 * sous les yeux de la personne : fiche clôturée, CR, statistiques). Quelques Ko au plus ; évincés au calcul suivant.
 * « Libérer l'espace » (geste explicite) n'applique pas cette garde.
 */
export const RECENT_GRACE_MS = 30 * 60_000;

/** Ressource de cache (purgée à la déconnexion : la pause repart de zéro avec un autre compte). */
export const STORAGE_PREFS = 'storage.prefs';

interface StoragePrefs {
  preloadPausedUntil: string | null;
}

// ─── Types publics ────────────────────────────────────────────────────────────────────────────

export type StorageLevel = 'normal' | 'reduced' | 'minimal' | 'unknown';
export type StorageModule =
  | 'study'
  | 'events'
  | 'assembly'
  | 'goals'
  | 'care'
  | 'teaching'
  | 'documents'
  | 'pilot'
  | 'system';

export const STORAGE_MODULES: readonly StorageModule[] = [
  'study',
  'events',
  'assembly',
  'goals',
  'care',
  'teaching',
  'documents',
  'pilot',
  'system',
];

export interface StorageUsage {
  ownerId: string;
  /** ISO. */
  measuredAt: string;
  /** L (null : inconnu, Expo web). */
  freeBytes: number | null;
  totalBytes: number | null;
  /** Octets (ressources + PDF pour 'documents'). */
  byModule: Record<StorageModule, number>;
  /** Somme de byModule. */
  totalBytes_offline: number;
  comfort: { pdf: number; pdfCount: number; teaching: number; teachingCount: number; details: number; total: number };
  /** C. */
  budget: number;
  level: StorageLevel;
  preloadPausedUntil: string | null;
}

// ─── Mesure ───────────────────────────────────────────────────────────────────────────────────

const IS_WEB = Platform.OS === 'web';

/**
 * Valeur d'espace disque, sinon null (Expo web : jamais appelée — le module web renvoie 0 et avertit).
 * D-HL-34 (JP 08/12, étape F) : sur natif, une valeur finie ≥ 0 est prise TELLE QUELLE — y compris 0, qui est le cas
 * même d'un disque plein (niveau `minimal`, tout le confort évincé). Seules une levée ou une valeur non numérique
 * (iOS renvoie `nil` quand il ne sait pas) donnent « inconnu ». Android lit `File.getFreeSpace` (blocs réservés
 * compris) : l'écart avec l'espace réellement écrivable est à constater en recette (R-S2).
 */
function diskValue(read: () => number): number | null {
  if (IS_WEB) return null;
  try {
    const v = read();
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
  } catch {
    return null;
  }
}

function moduleOf(resource: string): StorageModule {
  if (resource.startsWith('study.')) return 'study';
  if (resource.startsWith('events.')) return 'events';
  if (resource.startsWith('assembly.')) return 'assembly';
  if (resource.startsWith('goals.')) return 'goals';
  if (resource.startsWith('care.')) return 'care';
  if (resource.startsWith('teaching.')) return 'teaching';
  if (resource.startsWith('documents.')) return 'documents';
  if (resource.startsWith('lead.')) return 'pilot';
  return 'system';
}

/** Niveau selon L (contrat §4.3). */
export function storageLevel(free: number | null): StorageLevel {
  if (free == null) return 'unknown';
  if (free < FREE_ESSENTIAL_ONLY) return 'minimal';
  if (free < FREE_NO_PRELOAD) return 'reduced';
  return 'normal';
}

/** C = level === 'minimal' ? 0 : L == null ? P : min(P, floor(COMFORT_SHARE × (L + U))). */
export function comfortBudget(free: number | null, used: number): number {
  const level = storageLevel(free);
  if (level === 'minimal') return 0;
  if (free == null) return COMFORT_CAP;
  return Math.min(COMFORT_CAP, Math.floor(COMFORT_SHARE * (free + used)));
}

async function readPrefs(ownerId: string): Promise<StoragePrefs> {
  try {
    const env = await readOwned<StoragePrefs>(ownerId, STORAGE_PREFS);
    const v = env?.value?.preloadPausedUntil;
    return { preloadPausedUntil: typeof v === 'string' ? v : null };
  } catch {
    return { preloadPausedUntil: null };
  }
}

/** Pause D-HL-36 en cours (ISO de fin), sinon null. */
function activePause(prefs: StoragePrefs): string | null {
  const until = prefs.preloadPausedUntil ? Date.parse(prefs.preloadPausedUntil) : NaN;
  return !Number.isNaN(until) && until > Date.now() ? prefs.preloadPausedUntil : null;
}

interface Measure {
  usage: StorageUsage;
  /** Poids de chaque ressource (pour l'éviction des chapitres et des détails). */
  sizes: Record<string, number>;
  /** Entrées des index LRU : [index, ressource, dernier usage]. */
  detailEntries: { index: string; resource: string; at: string }[];
}

async function measure(ownerId: string): Promise<Measure> {
  const sizes = await ownedResourceSizes(ownerId);
  const byModule = Object.fromEntries(STORAGE_MODULES.map((m) => [m, 0])) as Record<StorageModule, number>;
  let teaching = 0;
  let teachingCount = 0;
  Object.entries(sizes).forEach(([r, size]) => {
    byModule[moduleOf(r)] += size;
    if (r.startsWith('teaching.chapter.')) {
      teaching += size;
      teachingCount += 1;
    }
  });
  const pdf = await pdfComfortUsage(ownerId);
  byModule.documents += pdf.bytes;

  const detailEntries: Measure['detailEntries'] = [];
  const seen = new Set<string>();
  let details = 0;
  for (const index of DETAIL_INDEXES) {
    const entries = await readCacheIndex(ownerId, index);
    for (const [resource, at] of entries) {
      detailEntries.push({ index, resource, at });
      if (seen.has(resource)) continue;
      seen.add(resource);
      details += sizes[resource] ?? 0;
    }
  }

  const free = diskValue(() => Paths.availableDiskSpace);
  const total = diskValue(() => Paths.totalDiskSpace);
  const comfortTotal = pdf.bytes + teaching + details;
  const prefs = await readPrefs(ownerId);
  const usage: StorageUsage = {
    ownerId,
    measuredAt: new Date().toISOString(),
    freeBytes: free,
    totalBytes: total,
    byModule,
    totalBytes_offline: STORAGE_MODULES.reduce((s, m) => s + byModule[m], 0),
    comfort: { pdf: pdf.bytes, pdfCount: pdf.count, teaching, teachingCount, details, total: comfortTotal },
    budget: comfortBudget(free, comfortTotal),
    level: storageLevel(free),
    preloadPausedUntil: activePause(prefs),
  };
  return { usage, sizes, detailEntries };
}

// ─── Dernière mesure publiée (carte « Stockage ») ─────────────────────────────────────────────

let lastUsage: StorageUsage | null = null;
const listeners = new Set<() => void>();

function publishUsage(u: StorageUsage | null) {
  // Une mesure d'un compte qui n'est plus le propriétaire courant n'est jamais montrée.
  if (u && currentOfflineOwner() !== u.ownerId) return;
  lastUsage = u;
  listeners.forEach((l) => {
    try {
      l();
    } catch {
      // Un écouteur fautif ne casse pas la mesure.
    }
  });
}

function subscribeUsage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getUsage = () => lastUsage;

/** Dernière mesure publiée (carte Stockage) : useSyncExternalStore. */
export function useStorageUsage(): StorageUsage | null {
  return useSyncExternalStore(subscribeUsage, getUsage, getUsage);
}

/** Crochet `release` (changement de session) : la dernière mesure est oubliée. */
export function forgetStorageUsage(): void {
  lastEnforceAt.clear();
  lastUsage = null;
  listeners.forEach((l) => l());
}

// ─── Opérations sérialisées ───────────────────────────────────────────────────────────────────

let chain: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(task, task);
  chain = run.catch(() => undefined);
  return run;
}

const lastEnforceAt = new Map<string, number>();

/**
 * D-HL-36 (JP 08/12, étape F) : génération du confort, incrémentée par « Libérer l'espace ». Un passage de
 * préchargement (`teaching.pack`) la lit avant sa boucle et s'arrête — sans écrire `completeAt` — si elle a changé
 * entre-temps : sinon un passage déjà lancé re-remplirait l'espace que la personne vient de libérer.
 */
let comfortGen = 0;
export function comfortGeneration(): number {
  return comfortGen;
}

/** Mesure seule (aucune éviction). Ne lève jamais (mesure vide en cas de panne). */
export async function measureStorage(ownerId: string): Promise<StorageUsage> {
  try {
    const { usage } = await measure(ownerId);
    publishUsage(usage);
    return usage;
  } catch {
    const byModule = Object.fromEntries(STORAGE_MODULES.map((m) => [m, 0])) as Record<StorageModule, number>;
    return {
      ownerId,
      measuredAt: new Date().toISOString(),
      freeBytes: null,
      totalBytes: null,
      byModule,
      totalBytes_offline: 0,
      comfort: { pdf: 0, pdfCount: 0, teaching: 0, teachingCount: 0, details: 0, total: 0 },
      budget: COMFORT_CAP,
      level: 'unknown',
      preloadPausedUntil: null,
    };
  }
}

/**
 * D-HL-34 (JP 08/12, étape G, contrat 06 §14.G) : le calcul et « Libérer l'espace » ne tournent que pour le compte
 * propriétaire, session active (non suspendue) ET file liée à ce compte — jamais pendant une transition de session,
 * où une mémoire lue vide ferait passer les PDF gardés pour orphelins.
 */
function sessionBound(ownerId: string): boolean {
  return (
    currentOfflineOwner() === ownerId && isOfflineOwnerActive(ownerId) && getOutboxSnapshot().ownerId === ownerId
  );
}

/** D-HL-35 — niveau 3 : détails LRU les plus anciens, toutes familles confondues, jusqu'à `bytes`. */
async function evictDetails(ownerId: string, m: Measure, bytes: number): Promise<number> {
  if (bytes <= 0 || m.detailEntries.length === 0) return 0;
  // D-HL-35 (étape F) : jamais une vue touchée depuis moins de RECENT_GRACE_MS (écran peut-être ouvert).
  const graceLimit = new Date(Date.now() - RECENT_GRACE_MS).toISOString();
  const sorted = [...m.detailEntries].filter((e) => e.at < graceLimit).sort((a, b) => a.at.localeCompare(b.at));
  const counts = new Map<string, number>();
  let planned = 0;
  for (const e of sorted) {
    if (planned >= bytes) break;
    counts.set(e.index, (counts.get(e.index) ?? 0) + 1);
    planned += m.sizes[e.resource] ?? 0;
  }
  let freed = 0;
  for (const [index, count] of counts) {
    // Étape G : borne de date passée à l'éviction — une vue touchée entre la mesure et l'éviction n'est jamais prise.
    const removed = await evictFromCacheIndex(ownerId, index, count, { before: graceLimit });
    removed.forEach((r) => {
      freed += m.sizes[r] ?? 0;
    });
  }
  return freed;
}

/**
 * Mesure puis éviction si U > C (contrat §4.4). Sérialisée ; au plus une fois par minute et par compte sauf `force`.
 * Ne lève jamais ; null si rien n'a été fait (throttle, compte qui n'est plus propriétaire).
 */
export function enforceStorageBudget(ownerId: string, opts?: { force?: boolean }): Promise<StorageUsage | null> {
  return serial(async () => {
    if (!sessionBound(ownerId)) return null;
    const last = lastEnforceAt.get(ownerId) ?? 0;
    if (!opts?.force && Date.now() - last < CHECK_THROTTLE_MS) return null;
    lastEnforceAt.set(ownerId, Date.now());
    try {
      // D-HL-33 : anciennes versions et aperçus orphelins nettoyés à chaque calcul.
      await purgeOrphanPdfs(ownerId);
      let m = await measure(ownerId);
      const { usage } = m;
      let need = usage.comfort.total - usage.budget;
      if (need > 0) {
        // 1. PDF gardés, les plus anciens d'abord (jamais celui ouvert).
        need -= await evictOldestFullPdfs(ownerId, need, { skipSlug: openReaderSlug() });
        // 2. Chapitres d'enseignement.
        if (need > 0) need -= await evictTeachingChapters(ownerId, need, m.sizes, RECENT_GRACE_MS);
        // 3. Détails LRU.
        if (need > 0) {
          m = await measure(ownerId);
          await evictDetails(ownerId, m, need);
        }
        m = await measure(ownerId);
      }
      publishUsage(m.usage);
      return m.usage;
    } catch {
      // Panne de disque : l'éviction s'arrête, retentée au prochain moment de calcul.
      return null;
    }
  });
}

/**
 * D-HL-34 (JP 08/12, étape F) : vrai si l'espace libre est CONNU et sous FREE_NO_PRELOAD (500 Mo) — plus aucun
 * préchargement de confort (détails LRU préchargés par une tâche, ex. les 5 CR d'`assembly.pack`). Synchrone, ne lève
 * jamais ; la pause D-HL-36 ne vise que les chapitres et n'est pas lue ici.
 */
export function lowDiskNoPreload(): boolean {
  const free = diskValue(() => Paths.availableDiskSpace);
  return free != null && free < FREE_NO_PRELOAD;
}

/** Faux si L < FREE_NO_PRELOAD, si la pause D-HL-36 court, ou si U ≥ C ; vrai si L inconnu (web) et pas de pause. */
export async function comfortPreloadAllowed(ownerId: string): Promise<boolean> {
  try {
    const { usage } = await measure(ownerId);
    return preloadAllowedFrom(usage);
  } catch {
    return false;
  }
}

function preloadAllowedFrom(usage: StorageUsage): boolean {
  if (usage.preloadPausedUntil) return false;
  if (usage.freeBytes != null && usage.freeBytes < FREE_NO_PRELOAD) return false;
  return usage.comfort.total < usage.budget;
}

/**
 * Octets de chapitres encore admissibles au préchargement : min(TEACHING_MAX_BYTES, C − U_pdf − U_details) −
 * U_teaching, ≥ 0 ; 0 si le préchargement de confort n'est pas permis. Mesure fraîche (sans throttle).
 */
export async function teachingPreloadAllowance(ownerId: string): Promise<number> {
  try {
    const { usage } = await measure(ownerId);
    if (!preloadAllowedFrom(usage)) return 0;
    const c = usage.comfort;
    return Math.max(0, Math.min(TEACHING_MAX_BYTES, usage.budget - c.pdf - c.details) - c.teaching);
  } catch {
    return 0;
  }
}

/**
 * « Libérer l'espace » (D-HL-36) : tout le confort (PDF gardés sauf celui ouvert, aperçus et orphelins, dossier
 * `documents-share`, chapitres, détails LRU) + pause du préchargement des chapitres pendant 7 jours. JAMAIS la file,
 * les magasins `*.local`, `meta`, le paquet Bertoua ni les listes. Renvoie les octets libérés (mesure avant / après).
 */
export function freeComfortSpace(ownerId: string): Promise<number> {
  return serial(async () => {
    if (!sessionBound(ownerId)) return 0;
    try {
      comfortGen += 1;
      const before = await measure(ownerId);
      await forgetAllFullPdfs(ownerId);
      await forgetAllTeachingChapters(ownerId, await listOwnedResources(ownerId));
      for (const index of DETAIL_INDEXES) await evictFromCacheIndex(ownerId, index, Number.MAX_SAFE_INTEGER);
      await writeOwned<StoragePrefs>(ownerId, STORAGE_PREFS, {
        preloadPausedUntil: new Date(Date.now() + PRELOAD_PAUSE_MS).toISOString(),
      });
      const after = await measure(ownerId);
      lastEnforceAt.set(ownerId, Date.now());
      publishUsage(after.usage);
      return Math.max(0, before.usage.totalBytes_offline - after.usage.totalBytes_offline);
    } catch {
      return 0;
    }
  });
}
