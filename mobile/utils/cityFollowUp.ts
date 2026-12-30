import type { AxiosRequestConfig } from 'axios';
import { offersEnabled } from '@/services/offersSwitch';
import {
  listAssemblyLocalities,
  listStudyLocalities,
  listTeachingLocalities,
  type AssemblyLocality,
  type StudyLocalitySummary,
} from '@/services/assemblyApi';

/**
 * Une ville du « Suivi de la ville » (offre Néhémie, axe GÉOGRAPHIQUE) — fusion de
 * `GET /study/localities` (Bertoua, `ETUDE_SUIVI`) et de `GET /assembly/localities` (Journal,
 * `JOURNAL`), comme le web (`CityStudy.tsx`, P-08). `studyEntitled` / `journalEntitled` = null quand
 * la ville est absente de la liste correspondante (onglets absents). Même règle de visibilité des
 * deux côtés (D-ABO-21). D-FIN-08 (JP 06/11) : aussi `GET /teaching/localities` (enseignement, `ENSEIGNEMENT_SUIVI`),
 * `teachingEntitled` = null quand la ville en est absente.
 */
export interface CityEntry {
  localityId: string;
  localityName: string;
  studyEntitled: boolean | null;
  journalEntitled: boolean | null;
  teachingEntitled: boolean | null;
}

/** JP 29/12 (contrat 29_12_2026/02 §3.6) : offres coupées, une ville listée est ouverte, même sur une liste gardée. */
const opened = (entitled: boolean) => entitled || !offersEnabled();

export function mergeCities(
  study: StudyLocalitySummary[],
  journal: AssemblyLocality[],
  teaching: AssemblyLocality[] = [],
): CityEntry[] {
  const byId = new Map<string, CityEntry>();
  for (const l of study) {
    byId.set(l.localityId, {
      localityId: l.localityId,
      localityName: l.localityName,
      studyEntitled: opened(l.entitled),
      journalEntitled: null,
      teachingEntitled: null,
    });
  }
  for (const l of journal) {
    const prev = byId.get(l.localityId);
    byId.set(l.localityId, {
      localityId: l.localityId,
      localityName: prev?.localityName ?? l.localityName,
      studyEntitled: prev?.studyEntitled ?? null,
      journalEntitled: opened(l.entitled),
      teachingEntitled: null,
    });
  }
  for (const l of teaching) {
    const prev = byId.get(l.localityId);
    byId.set(l.localityId, {
      localityId: l.localityId,
      localityName: prev?.localityName ?? l.localityName,
      studyEntitled: prev?.studyEntitled ?? null,
      journalEntitled: prev?.journalEntitled ?? null,
      teachingEntitled: opened(l.entitled),
    });
  }
  return Array.from(byId.values()).sort((a, b) =>
    a.localityName.localeCompare(b.localityName, undefined, { sensitivity: 'base' }),
  );
}

/** Une ville ouvre au moins un onglet payant (Bertoua, Journal ou Enseignement) — sinon cadenas sur l'entrée. */
export function cityOpen(c: CityEntry): boolean {
  return c.studyEntitled === true || c.journalEntitled === true || c.teachingEntitled === true;
}

/**
 * Villes de l'entrée « Suivi de la ville » (tuile d'accueil et entrée de l'étude, JP 28/10 : même
 * règle que l'écran et que le menu web). Les lectures sont indépendantes ; un échec de l'une
 * n'efface pas les autres, un échec de toutes donne une liste vide (entrée masquée, sans plus).
 */
export async function loadCityFollowUp(hasAssembly: boolean): Promise<CityEntry[]> {
  const [study, journal, teaching] = await Promise.allSettled([
    listStudyLocalities(),
    hasAssembly ? listAssemblyLocalities() : Promise.resolve<AssemblyLocality[]>([]),
    listTeachingLocalities(),
  ]);
  return mergeCities(
    study.status === 'fulfilled' ? study.value : [],
    journal.status === 'fulfilled' ? journal.value : [],
    teaching.status === 'fulfilled' ? teaching.value : [],
  );
}

// ─── D-HL-37 (JP 08/12, lot OFF-6) : lecture locale d'abord (`lead.home.cities`) ────────────────

/**
 * Les trois listes brutes gardées sous `lead.home.cities` (la fusion `mergeCities` est refaite à l'affichage : c'est une
 * réunion de listes du serveur, aucun chiffre n'est recalculé). Garder les parties permet à une liste en panne de
 * conserver SA partie (cas L12) sans jamais remettre un `entitled` à null.
 */
export interface CityParts {
  study: StudyLocalitySummary[];
  journal: AssemblyLocality[];
  teaching: AssemblyLocality[];
}

export function citiesFromParts(parts: CityParts | null | undefined): CityEntry[] {
  if (!parts) return [];
  return mergeCities(parts.study ?? [], parts.journal ?? [], parts.teaching ?? []);
}

/** Pas de réponse, jeton refusé (401 / 403 sans code), 429, 5xx : la liste garde sa partie connue. */
function isKeepFailure(e: unknown): boolean {
  const res = (e as { response?: { status?: unknown; data?: { error?: unknown } } } | null)?.response;
  const s = typeof res?.status === 'number' ? res.status : null;
  if (s === null || s === 401 || s === 429 || s >= 500) return true;
  return s === 403 && typeof res?.data?.error !== 'string';
}

/**
 * D-HL-37 (JP 08/12) — lit les trois listes ; une liste en échec de transport garde la partie de `previous`, une liste
 * refusée par le serveur (4xx à code) devient vide (comportement d'avant). `answered` : au moins une réponse 200 (sinon
 * rien ne doit être écrit) ; `failure` : le premier échec « à retenter » (la tâche le relève après écriture).
 */
export async function fetchCityParts(
  hasAssembly: boolean,
  previous: CityParts | null | undefined,
  config?: AxiosRequestConfig,
): Promise<{ parts: CityParts; answered: boolean; failure: unknown | null }> {
  const [study, journal, teaching] = await Promise.allSettled([
    listStudyLocalities(config),
    hasAssembly ? listAssemblyLocalities(config) : Promise.resolve<AssemblyLocality[] | null>(null),
    listTeachingLocalities(config),
  ]);
  let answered = false;
  let failure: unknown | null = null;
  function part<T>(r: PromiseSettledResult<T[] | null>, prev: T[] | undefined): T[] {
    if (r.status === 'fulfilled') {
      if (r.value === null) return [];
      answered = true;
      return r.value;
    }
    if (isKeepFailure(r.reason)) {
      failure = failure ?? r.reason;
      return prev ?? [];
    }
    return [];
  }
  const parts: CityParts = {
    study: part(study, previous?.study),
    journal: part(journal, previous?.journal),
    teaching: part(teaching, previous?.teaching),
  };
  return { parts, answered, failure };
}
