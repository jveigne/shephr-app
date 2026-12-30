import type { AxiosRequestConfig } from 'axios';
import { apiClient } from '@/services/apiClient';
import type { Language } from '@/services/authApi';

// Vie d'assemblée (plan 23/09, §5.2 — lot L5) : réunions, comptes rendus, modules d'enseignement,
// avancement. Tous les endpoints sont sous /api/church/assembly et gatés @RequiresModule("ASSEMBLY")
// (D-ASM-12) : sans abonnement, 403 MODULE_ACCESS_DENIED — l'onglet est de toute façon masqué.
// D-OFF-01 (JP 27/10) : ASSEMBLY est désormais GRATUIT et ouvert par défaut (désactivable par
// ministère par le SUPER_ADMIN) ; au-delà de l'assemblée gratuite, les routes d'une autre assemblée
// répondent 403 `MODULE_ACCESS_DENIED` / `HIERARCHIE_SUIVI` (offre Caleb, D-OFF-02 / D-OFF-04).
// Dates LocalDate = 'yyyy-MM-dd' ; Instant = ISO.

/**
 * Mirrors com.excellence.back.assembly.AssemblyDtos.AssemblyUnitResponse
 *
 * D-OFF-02 (JP 27/10, plan `05_Plan_Offres_Caleb_Nehemie.md` §3.2-§3.3) : `GET /units` ne suit plus
 * la géographie — il renvoie l'« assemblée gratuite » du compte (`free = true` : rattachement, à
 * défaut sa plus ancienne affectation de DIRIGEANT_UNITE) puis, avec l'offre Caleb
 * (HIERARCHIE_SUIVI), les assemblées de sa CHAÎNE de supervision (`free = false`). Toute autre
 * assemblée répond 403 `MODULE_ACCESS_DENIED` / `HIERARCHIE_SUIVI` (verrou Caleb, jamais un toast).
 */
export interface AssemblyUnit {
  id: string;
  name: string;
  cityId: string | null;
  cityName: string | null;
  /**
   * D-OFF-02 (JP 27/10) : assemblée gratuite du compte (CR, journal, réunions, présences, avancement
   * et Member Care sans abonnement). Facultatif : absent d'un serveur antérieur au lot (traité vrai).
   */
  free?: boolean;
  /**
   * D-ASM-03 / RG-ASM-04 : le caller est l'un des DIRIGEANT_UNITE de l'assemblée — et, depuis
   * D-OFF-02 (JP 27/10), l'assemblée est sa gratuite ou il a l'offre Caleb. Calculé PAR LE SERVEUR.
   */
  canWrite: boolean;
  /** D-ASM-17 : le caller en est MEMBRE — lecture seule + avancement personnel. */
  member: boolean;
  /** D-ETU-24 (JP 21/10) : langue de l'assemblée (défaut FR). */
  language: Language;
  // JP 29/12 (contrat 29_12_2026/02 §6.9) — ajouts ; absents d'un serveur antérieur et d'une liste gardée d'avant.
  status?: AssemblyStatus;
  /** Jour d'effet du statut (`AAAA-MM-JJ`) ; après ce jour, une assemblée non active n'accepte plus de saisie. */
  statusEffectiveDate?: string | null;
  /** Dirigeant principal ; null = « sans dirigeant ». */
  principalName?: string | null;
  coLeaders?: AssemblyCoLeader[] | null;
  quartierName?: string | null;
  teamName?: string | null;
  centreName?: string | null;
}

export type AssemblyStatus = 'ACTIVE' | 'INACTIVE' | 'FERMEE';

export interface AssemblyCoLeader {
  fullName: string;
  coRole: 'FRACTION_DU_PAIN' | 'MESSAGE' | 'ASPECTS_PRATIQUES' | 'AUTRE' | null;
  /** Libellé libre d'un rôle « Autre ». */
  coRoleLabel: string | null;
}

export const STOP_REASONS = ['PLUS_DE_MEMBRES', 'DIRIGEANT_PARTI', 'DEMENAGEMENT', 'FUSION', 'AUTRE'] as const;
export type StopReason = (typeof STOP_REASONS)[number];

/** Mirrors com.excellence.back.org.city.CityDtos.StopReportRequest */
export interface StopReportRequest {
  sinceDate: string;
  reason: StopReason | null;
  comment: string | null;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.RosterEntry */
export interface RosterEntry {
  userId: string;
  fullName: string;
  role: 'MEMBRE' | 'DIRIGEANT_UNITE';
}

/**
 * Mirrors com.excellence.back.assembly.AssemblyDtos.ChapterDto — `part*` null si le module n'a pas
 * de parties (JP 24/09 : la numérotation repart à 1 dans chaque partie, un chapitre s'identifie
 * donc par (partie, numéro)). `orderIndex` = rang dans le module entier.
 */
export interface TeachingChapter {
  id: string;
  number: number;
  title: string | null;
  orderIndex: number;
  partId: string | null;
  partNumber: number | null;
  partTitle: string | null;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.PartDto */
export interface TeachingPart {
  id: string;
  number: number;
  title: string | null;
  orderIndex: number;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.TeachingModuleDto */
export interface TeachingModule {
  id: string;
  name: string;
  bookTitle: string;
  orderIndex: number;
  /** Vide = module sans parties ; sinon chaque chapitre porte sa partie. */
  parts: TeachingPart[];
  chapters: TeachingChapter[];
}

/**
 * Mirrors com.excellence.back.assembly.AssemblyDtos.MeetingRequest — sert au POST ET au PATCH
 * (le PATCH remplace tous les champs, lot L3).
 */
export interface MeetingRequest {
  meetingDate: string;
  breadBreaking?: boolean;
  attendeeIds?: string[];
  moduleId?: string | null;
  chapterIds?: string[];
  /**
   * D-JRN-01 / RG-JRN-09 (JP 30/11) : personnes sans l'application cochées présentes (de CETTE
   * assemblée). RG-JRN-10 : absent au PATCH = inchangé (anciens builds) — l'app à jour l'envoie
   * toujours (`[]` pour vider).
   */
  guestIds?: string[];
  /** D-JRN-08 (JP 30/11) : « Ce que nous avons fait en plus » (≤ 5 000) ; `""` vide, absent au PATCH = inchangé. */
  notes?: string | null;
  /** D-JRN-09 (JP 30/11) : sujets de prière, CONFIDENTIELS (≤ 5 000) ; `""` vide, absent au PATCH = inchangé. */
  prayerTopics?: string | null;
  /**
   * D-HL-21 (JP 07/12, contrat 07_12_2026/04 §6.2) : POST = identifiant de CRÉATION (rejeu → 200 avec l'existant) ;
   * PATCH = identifiant d'OPÉRATION (même valeur que la dernière écriture → 200 sans rien réécrire). Absent (web,
   * anciens builds) : comportement inchangé.
   */
  clientId?: string;
  /**
   * D-HL-21 (JP 07/12) : PATCH seulement — date de dernière modification connue du téléphone (`updatedAt ?? createdAt`) ;
   * différente de celle du serveur (à la milliseconde) → 422 `MEETING_CHANGED_SINCE`, rien n'est écrasé.
   */
  baseUpdatedAt?: string;
}

// ─── Personnes sans l'application (lot JRN, JP 30/11 — contrat 30_11_2026/03 §4) ───────────────

/** D-JRN-01 (JP 30/11) : type d'une personne sans l'application. */
export type AssemblyGuestKind = 'FRERE' | 'INVITE';

/**
 * Mirrors com.excellence.back.assembly.AssemblyDtos.AssemblyGuestDto — D-JRN-01 / 04 (JP 30/11) :
 * fiche PERSISTANTE de l'assemblée, recochée de réunion en réunion ; jamais un compte (pas de fiche
 * Member Care, D-JRN-07). `deletable` = aucune présence, CR supprimés compris (RG-JRN-07).
 */
export interface AssemblyGuest {
  id: string;
  unitId: string;
  displayName: string;
  kind: AssemblyGuestKind;
  archived: boolean;
  attendanceCount: number;
  lastAttendedDate: string | null;
  deletable: boolean;
  createdAt: string;
}
/** Mirrors com.excellence.back.assembly.AssemblyDtos.AssemblyGuestRequest */
export interface AssemblyGuestRequest {
  displayName: string;
  kind: AssemblyGuestKind;
  /** D-HL-21 / D-HL-22 (JP 07/12) : identifiant de création (rejeu → 200 avec la fiche existante). Absent : inchangé. */
  clientId?: string;
}
/** Mirrors com.excellence.back.assembly.AssemblyDtos.AssemblyGuestPatch — champ absent = inchangé. */
export interface AssemblyGuestPatch {
  displayName?: string;
  kind?: AssemblyGuestKind;
  archived?: boolean;
}
/** Mirrors com.excellence.back.assembly.AssemblyDtos.MeetingGuestDto — instantané du nom et du type (RG-JRN-08). */
export interface MeetingGuest {
  guestId: string;
  displayName: string;
  kind: AssemblyGuestKind;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.MeetingSummary */
export interface MeetingSummary {
  id: string;
  unitId: string;
  unitName: string | null;
  meetingDate: string;
  breadBreaking: boolean;
  /** D-JRN-05 (JP 30/11) : TOTAL des présents — comptes + personnes sans l'application (RG-JRN-15). */
  attendeeCount: number;
  moduleId: string | null;
  moduleName: string | null;
  bookTitle: string | null;
  /** Chapitres lus, dans l'ordre du module. */
  chapters: TeachingChapter[];
  /** D-ASM-17 : le caller était coché présent. */
  attended: boolean;
  /** D-JRN-05 (JP 30/11) : dont présents sans l'application. Absent d'un serveur antérieur → lu 0. */
  withoutAppCount?: number;
  /** D-JRN-05 (JP 30/11) : dont invités (`INVITE`, instantané). Absent d'un serveur antérieur → lu 0. */
  invitedCount?: number;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.AttendeeDto — RG-ASM-07 : nom instantané. */
export interface MeetingAttendee {
  userId: string;
  displayName: string;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.MeetingDetailResponse */
export interface MeetingDetail {
  id: string;
  unitId: string;
  /** null seulement si l'assemblée n'est plus résolue (backend : AssemblyRef absent). */
  unitName: string | null;
  meetingDate: string;
  breadBreaking: boolean;
  attendees: MeetingAttendee[];
  moduleId: string | null;
  moduleName: string | null;
  bookTitle: string | null;
  chapters: TeachingChapter[];
  canWrite: boolean;
  createdById: string | null;
  createdAt: string | null;
  updatedById: string | null;
  updatedAt: string | null;
  /** D-JRN-01 / RG-JRN-08 (JP 30/11) : présents sans l'application (instantanés). `attendees` = comptes seuls. */
  guests: MeetingGuest[];
  /** D-JRN-08 (JP 30/11) : « Ce que nous avons fait en plus » ; null si vide. */
  notes: string | null;
  /** D-JRN-09 / RG-JRN-14 (JP 30/11) : null si vide OU non lisible par le caller. */
  prayerTopics: string | null;
  /** RG-JRN-13 (JP 30/11) : dirigeant de l'assemblée ou compte coché présent — calculé PAR LE SERVEUR. */
  prayerTopicsVisible: boolean;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.ModuleProgress — RG-ASM-08. */
export interface ModuleProgress {
  moduleId: string;
  moduleName: string;
  bookTitle: string;
  /** false = module désactivé, listé car déjà lu (RG-ASM-02). */
  active: boolean;
  readCount: number;
  totalCount: number;
  percent: number;
  lastChapterId: string | null;
  /** Partie du dernier chapitre lu ; null si le module n'a pas de parties. */
  lastPartNumber: number | null;
  lastChapterNumber: number | null;
  lastReadDate: string | null;
  readChapterIds: string[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.UnitProgressResponse */
export interface UnitProgress {
  unitId: string;
  unitName: string;
  cityName: string | null;
  lastMeetingDate: string | null;
  modules: ModuleProgress[];
}

/** Codes 422 métier du lot L3 (+ lot JRN, JP 30/11, contrat §4.6 / §5.1), traduits sous `assemblyLife.errors.*`. */
export const ASSEMBLY_ERROR_CODES = [
  'MEETING_ALREADY_EXISTS',
  'ATTENDEE_NOT_IN_ASSEMBLY',
  'CHAPTERS_FROM_SEVERAL_MODULES',
  'TEACHING_MODULE_INACTIVE',
  'GUEST_NAME_INVALID',
  'GUEST_ALREADY_EXISTS',
  'GUEST_LIMIT_REACHED',
  'GUEST_HAS_ATTENDANCES',
  'GUEST_NOT_IN_ASSEMBLY',
  'GUEST_ARCHIVED',
  'MEETING_NOTES_TOO_LONG',
  'MEETING_PRAYER_TOPICS_TOO_LONG',
  // D-FIN-01 (JP 06/11) : un module `PERSONAL` (enseignement individuel) ne se note pas dans un CR.
  'TEACHING_MODULE_PERSONAL',
];

/**
 * D-HL-21 (JP 07/12, contrat 07_12_2026/04 §6.2 / §6.6) : refus 422 des écritures HORS LIGNE (idempotence, conflit) —
 * traduits sous `offline.assembly.errors.*`, jamais sous `assemblyLife.errors.*`.
 */
export const ASSEMBLY_OFFLINE_ERROR_CODES = [
  'MEETING_CHANGED_SINCE',
  'MEETING_DELETED',
  'MEETING_CLIENT_ID_CONFLICT',
  'GUEST_CLIENT_ID_CONFLICT',
];

/** Traduit un refus 422 Vie d'assemblée (code dans `response.data.error`), sinon message serveur. */
export function assemblyErrorMessage(e: any, t: (k: string) => string, fallback: string): string {
  const code = e?.response?.data?.error;
  if (code && ASSEMBLY_ERROR_CODES.includes(code)) return t(`assemblyLife.errors.${code}`);
  return e?.response?.data?.message ?? fallback;
}

const BASE = '/api/church/assembly';

/**
 * D-HL-11 / RG-HL-45 (JP 07/12, lot OFF-3) : configuration facultative d'un appel de la Vie d'assemblée — délai court
 * d'une revalidation (`useOfflineResource`) ou jeton ÉPINGLÉ d'un envoi de file / d'une tâche de téléchargement
 * (`lotKit.pinned`). Absent : comportement inchangé.
 */
export type AssemblyCallConfig = Pick<AxiosRequestConfig, 'headers' | 'timeout'>;

/**
 * JP 29/12 (contrat 29_12_2026/02 §6.5) — le dirigeant SIGNALE l'arrêt de son assemblée ; un administrateur de la ville
 * décide du statut. Avec du réseau seulement, jamais mis en file.
 */
export async function reportAssemblyStop(unitId: string, body: StopReportRequest): Promise<void> {
  await apiClient.post(`/api/church/org/assemblies/${unitId}/stop-reports`, body);
}

/** Mirrors com.excellence.back.org.city.CityDtos.Member (champs utiles ici). */
export interface AssemblyMember {
  id: string;
  fullName: string;
  isLeader: boolean;
  active: boolean;
}

export async function listAssemblyMembers(unitId: string): Promise<AssemblyMember[]> {
  const { data } = await apiClient.get<AssemblyMember[]>(`/api/church/org/assemblies/${unitId}/members`);
  return data;
}

/** Mirrors com.excellence.back.org.leadership.CoLeaderRole — ce que fait la personne dans l'assemblée (facultatif). */
export const APPOINT_ROLES = ['FRACTION_DU_PAIN', 'MESSAGE', 'ASPECTS_PRATIQUES', 'AUTRE'] as const;
export type AppointRole = (typeof APPOINT_ROLES)[number];

/** JP 29/12 : un dirigeant nomme dirigeant un membre de son assemblée (à la suite des autres). */
export async function appointAssemblyLeader(
  unitId: string,
  body: { userId: string; coRole?: AppointRole; coRoleLabel?: string },
): Promise<void> {
  await apiClient.post(`/api/church/org/assemblies/${unitId}/co-leaders`, body);
}

const STOP_REPORT_CODES = [
  'STOP_REPORT_PENDING',
  'ASSEMBLY_NOT_ACTIVE',
  'START_DATE_INVALID',
  'UNIT_STATUS_COMMENT_REQUIRED',
  'UNAUTHORIZED_ACCESS',
];

export function stopReportErrorMessage(e: any, t: (k: string) => string): string {
  if (!e?.response) return t('offline.onlineOnlyHint');
  const code = e.response.data?.error;
  if (STOP_REPORT_CODES.includes(code)) return t(`assemblyLife.stop.errors.${code}`);
  return e.response.data?.message ?? t('assemblyLife.stop.errors.generic');
}

export async function listAssemblyUnits(cfg?: AssemblyCallConfig): Promise<AssemblyUnit[]> {
  const { data } = await apiClient.get<AssemblyUnit[]>(`${BASE}/units`, cfg);
  return data;
}

export async function getRoster(unitId: string, cfg?: AssemblyCallConfig): Promise<RosterEntry[]> {
  const { data } = await apiClient.get<RosterEntry[]>(`${BASE}/units/${unitId}/roster`, cfg);
  return data;
}

export async function listTeachingModules(cfg?: AssemblyCallConfig): Promise<TeachingModule[]> {
  const { data } = await apiClient.get<TeachingModule[]>(`${BASE}/teaching-modules`, cfg);
  return data;
}

export async function listMeetings(unitId: string, year?: number, cfg?: AssemblyCallConfig): Promise<MeetingSummary[]> {
  const { data } = await apiClient.get<MeetingSummary[]>(`${BASE}/units/${unitId}/meetings`, {
    ...cfg,
    params: year != null ? { year } : undefined,
  });
  return data;
}

export async function createMeeting(unitId: string, payload: MeetingRequest, cfg?: AssemblyCallConfig): Promise<MeetingDetail> {
  const { data } = await apiClient.post<MeetingDetail>(`${BASE}/units/${unitId}/meetings`, payload, cfg);
  return toMeetingDetail(data);
}

/**
 * D-HL-21 (JP 07/12, contrat 07_12_2026/04 §6.6) : création AVEC `clientId` — `created` = 201 ; 200 = REJEU (la réunion
 * existait déjà pour ce `clientId` : l'état envoyé n'a peut-être pas été appliqué, la file enchaîne un PATCH).
 */
export async function createMeetingIdempotent(
  unitId: string,
  payload: MeetingRequest & { clientId: string },
  cfg?: AssemblyCallConfig,
): Promise<{ detail: MeetingDetail; created: boolean }> {
  const res = await apiClient.post<MeetingDetail>(`${BASE}/units/${unitId}/meetings`, payload, cfg);
  return { detail: toMeetingDetail(res.data), created: res.status !== 200 };
}

export async function getMeeting(id: string, cfg?: AssemblyCallConfig): Promise<MeetingDetail> {
  const { data } = await apiClient.get<MeetingDetail>(`${BASE}/meetings/${id}`, cfg);
  return toMeetingDetail(data);
}

export async function updateMeeting(id: string, payload: MeetingRequest, cfg?: AssemblyCallConfig): Promise<MeetingDetail> {
  const { data } = await apiClient.patch<MeetingDetail>(`${BASE}/meetings/${id}`, payload, cfg);
  return toMeetingDetail(data);
}

/** Contrat JRN §10 (JP 30/11) : robustesse face à un serveur antérieur au lot. */
function toMeetingDetail(d: MeetingDetail): MeetingDetail {
  const visible = d?.prayerTopicsVisible ?? false;
  return {
    ...d,
    guests: d?.guests ?? [],
    notes: d?.notes ?? null,
    prayerTopics: visible ? (d?.prayerTopics ?? null) : null,
    prayerTopicsVisible: visible,
  };
}

/** D-JRN-01 (JP 30/11) : même lecture que le roster ; `includeArchived` pour l'écran de gestion. */
export async function listAssemblyGuests(
  unitId: string,
  includeArchived = false,
  cfg?: AssemblyCallConfig,
): Promise<AssemblyGuest[]> {
  const { data } = await apiClient.get<AssemblyGuest[]>(`${BASE}/units/${unitId}/guests`, {
    ...cfg,
    params: { includeArchived },
  });
  return data ?? [];
}

/** D-JRN-02 / 03 (JP 30/11) : droit = écrire un CR de l'assemblée (canWrite). 201. */
export async function createAssemblyGuest(
  unitId: string,
  body: AssemblyGuestRequest,
  cfg?: AssemblyCallConfig,
): Promise<AssemblyGuest> {
  const { data } = await apiClient.post<AssemblyGuest>(`${BASE}/units/${unitId}/guests`, body, cfg);
  return data;
}

/** D-JRN-04 (JP 30/11) : renommer, changer le type, (dés)archiver — champ absent = inchangé. */
export async function updateAssemblyGuest(guestId: string, body: AssemblyGuestPatch): Promise<AssemblyGuest> {
  const { data } = await apiClient.patch<AssemblyGuest>(`${BASE}/guests/${guestId}`, body);
  return data;
}

/** RG-JRN-07 (JP 30/11) : seulement sans aucune présence, sinon 422 `GUEST_HAS_ATTENDANCES`. */
export async function deleteAssemblyGuest(guestId: string): Promise<void> {
  await apiClient.delete(`${BASE}/guests/${guestId}`);
}

export async function deleteMeeting(id: string, cfg?: AssemblyCallConfig): Promise<void> {
  await apiClient.delete(`${BASE}/meetings/${id}`, cfg);
}

export async function getUnitProgress(unitId: string, cfg?: AssemblyCallConfig): Promise<UnitProgress> {
  const { data } = await apiClient.get<UnitProgress>(`${BASE}/units/${unitId}/progress`, cfg);
  return data;
}

/**
 * Mirrors com.excellence.back.assembly.AssemblyDtos.MyProgressResponse — D-ASM-17 : avancement
 * calculé sur les seules réunions où le caller était présent (« ce qu'il a vu »).
 */
export interface MyProgress {
  attendedCount: number;
  lastAttendedDate: string | null;
  modules: ModuleProgress[];
}

/** D-ASM-17 : réunions où je suis coché présent, toutes assemblées, plus récentes d'abord. */
export async function getMyMeetings(cfg?: AssemblyCallConfig): Promise<MeetingSummary[]> {
  const { data } = await apiClient.get<MeetingSummary[]>(`${BASE}/me/meetings`, cfg);
  return data;
}

export async function getMyProgress(cfg?: AssemblyCallConfig): Promise<MyProgress> {
  const { data } = await apiClient.get<MyProgress>(`${BASE}/me/progress`, cfg);
  return data;
}

export async function getProgressOverview(moduleId?: string, cfg?: AssemblyCallConfig): Promise<UnitProgress[]> {
  const { data } = await apiClient.get<UnitProgress[]>(`${BASE}/progress`, {
    ...cfg,
    params: moduleId ? { moduleId } : undefined,
  });
  return data;
}

/**
 * Mirrors com.excellence.back.assembly.AssemblyDtos.UnitMeetingStats — D-ASM-18 (JP 08/10) :
 * statistiques de Vie d'assemblée affichées dans la Hiérarchie. Une ligne par assemblée VISIBLE
 * (même ensemble que `/units`), y compris sans réunion (compteurs à 0). Les compteurs portent sur
 * les réunions non supprimées de [from, to] ; `lastMeetingDate` est la dernière réunion TOUTES
 * PÉRIODES confondues (alerte « sans CR depuis 3 semaines »), null si aucune. Que des nombres :
 * aucun nom de personne (D-ASM-18).
 */
export interface UnitMeetingStats {
  unitId: string;
  unitName: string;
  cityName: string | null;
  meetingCount: number;
  /** Σ des présents de chaque réunion de la plage — D-JRN-05 (JP 30/11) : personnes sans l'application incluses. */
  attendanceTotal: number;
  /** Présents distincts sur la plage, dans CETTE assemblée — comptes + personnes sans l'application (RG-JRN-16). */
  distinctAttendees: number;
  breadBreakingCount: number;
  lastMeetingDate: string | null;
  /** RG-JRN-16 (JP 30/11) : Σ des présences sans l'application. Absent d'un serveur antérieur → 0. */
  withoutAppTotal?: number;
  /** RG-JRN-16 (JP 30/11) : Σ des présences `INVITE`. Absent d'un serveur antérieur → 0. */
  invitedTotal?: number;
}

/** D-ASM-18 — `from`/`to` 'yyyy-MM-dd' inclus, au plus 366 jours (400 sinon). */
export async function getAssemblyStats(from: string, to: string, config?: AxiosRequestConfig): Promise<UnitMeetingStats[]> {
  // D-HL-37 (JP 08/12) : `config` facultatif (délai / jeton épinglé des lectures de pilotage hors ligne).
  const { data } = await apiClient.get<UnitMeetingStats[]>(`${BASE}/stats`, { ...config, params: { from, to } });
  return data;
}

/**
 * Mirrors com.excellence.back.assembly.AssemblyDtos.MeetingSummaryLite — O6 (plan 27/10
 * `05_Plan_Offres_Caleb_Nehemie.md` §4, D-OFF-05 par analogie, P-03) : comme `MeetingDetail`, mais
 * le NOMBRE de présents (`attendeeCount`) à la place de la liste nommée `attendees`. Renvoyé par
 * `GET /meetings?unitIds=` (journal consolidé Caleb) : aucun nom de personne n'y transite ; les noms
 * restent dans le détail d'un CR que l'on a le droit de lire.
 */
export interface MeetingSummaryLite {
  id: string;
  unitId: string;
  unitName: string | null;
  meetingDate: string;
  breadBreaking: boolean;
  /** D-JRN-05 (JP 30/11) : total — comptes + personnes sans l'application ; jamais un nom (D-JRN-06). */
  attendeeCount: number;
  /** D-JRN-05 (JP 30/11) : dont sans l'application. */
  withoutAppCount: number;
  /** D-JRN-05 (JP 30/11) : dont invités. */
  invitedCount: number;
  moduleId: string | null;
  moduleName: string | null;
  bookTitle: string | null;
  chapters: TeachingChapter[];
  canWrite: boolean;
  // D-FIX-2A (JP 29/10, constat E-13) : `createdById` / `updatedById` retirés du contrat — aucun
  // identifiant d'auteur dans une vue consolidée.
  createdAt: string | null;
  updatedAt: string | null;
}

/** Le backend refuse plus de 200 assemblées par appel ; on découpe par 100 (D-ASM-18). */
const MEETINGS_RANGE_CHUNK = 100;

/**
 * D-ASM-18 — réunions (chapitres et NOMBRE de présents, O6) de plusieurs assemblées sur une plage,
 * pour le journal consolidé. Un appel par paquet de 100 assemblées, en séquence ; l'ordre global
 * n'est pas garanti d'un paquet à l'autre (le journal regroupe et trie lui-même).
 * Serveur antérieur au lot (liste `attendees` encore présente) : seul son nombre est gardé, les
 * noms sont jetés ici et ne vont jamais plus loin.
 */
export async function listMeetingsInRange(
  unitIds: string[],
  from: string,
  to: string,
  config?: AxiosRequestConfig,
): Promise<MeetingSummaryLite[]> {
  const out: MeetingSummaryLite[] = [];
  for (let i = 0; i < unitIds.length; i += MEETINGS_RANGE_CHUNK) {
    const chunk = unitIds.slice(i, i + MEETINGS_RANGE_CHUNK);
    const { data } = await apiClient.get<any[]>(`${BASE}/meetings`, {
      ...config,
      params: { from, to, unitIds: chunk.join(',') },
    });
    for (const m of data ?? []) out.push(toMeetingLite(m));
  }
  return out;
}

/** Réunion consolidée : seul le NOMBRE de présents est gardé (O6) — les noms d'un serveur ancien sont jetés ici. */
function toMeetingLite(m: any): MeetingSummaryLite {
  // D-FIX-2A (E-13) : un serveur antérieur envoie encore les identifiants d'auteur — jetés ici aussi.
  // D-JRN-06 / D-JRN-09 (JP 30/11) : `guests`, `notes`, `prayerTopics` ne doivent pas transiter non plus.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { attendees, createdById, updatedById, guests, notes, prayerTopics, prayerTopicsVisible, ...rest } = m ?? {};
  return {
    ...rest,
    attendeeCount:
      typeof m?.attendeeCount === 'number'
        ? m.attendeeCount
        : (Array.isArray(attendees) ? attendees.length : 0) + (Array.isArray(guests) ? guests.length : 0),
    withoutAppCount: typeof m?.withoutAppCount === 'number' ? m.withoutAppCount : 0,
    invitedCount: typeof m?.invitedCount === 'number' ? m.invitedCount : 0,
    chapters: m?.chapters ?? [],
  } as MeetingSummaryLite;
}

// ─── Journal de la ville — offre Néhémie, code `JOURNAL` (D-OFF-05, JP 27/10 ; lève M-01, JP 28/10) ───
//
// Axe GÉOGRAPHIQUE (`getAllVisibleLocalityIds`, D-ABO-21), lecture seule. Sans `JOURNAL` actif sur la
// ville, `/locality/{id}/**` répond 403 `MODULE_ACCESS_DENIED` enrichi `details { moduleCode: 'JOURNAL',
// nodeId: ville, canSubscribe }` (`cityJournalAccessDenied`) → verrou, jamais un toast. AUCUN nom de
// personne : nombres et noms d'assemblées seulement. Miroirs identiques au web (`web/src/services/assemblyApi.ts`).

/** Mirrors com.excellence.back.assembly.AssemblyDtos.AssemblyLocality — même forme que `StudyLocalitySummary`. */
export interface AssemblyLocality {
  localityId: string;
  localityName: string;
  assemblyCount: number;
  /** `JOURNAL` actif sur la ville (cadenas sinon) — affichage seulement, le serveur reste juge. */
  entitled: boolean;
  /** RG-ABO-22 — le compte peut souscrire pour cette ville (web seulement : jamais lu pour un paiement ici). */
  canSubscribe: boolean;
  /**
   * D-ESS-10 / RG-ESS-19 (JP 30/11) — l'essai Néhémie d'un an peut être activé sur cette ville par
   * l'appelant (serveur seul). Absent = false. Miroir de parité : l'app décide d'après
   * `GET /entitlements?nodeId=` (avenant 02 §6.2).
   */
  trialAvailable?: boolean;
}

/** Villes visibles du compte pour le journal de ville (D-ABO-21) ; vide pour un membre ou un dirigeant d'unité. */
export async function listAssemblyLocalities(config?: AxiosRequestConfig): Promise<AssemblyLocality[]> {
  const { data } = await apiClient.get<AssemblyLocality[]>(`${BASE}/localities`, config);
  return data ?? [];
}

/** Une ligne par assemblée de la ville (compteurs bornés à [from, to], ≤ 366 jours) — `JOURNAL`. */
export async function getLocalityMeetingStats(
  localityId: string,
  from: string,
  to: string,
  config?: AxiosRequestConfig,
): Promise<UnitMeetingStats[]> {
  const { data } = await apiClient.get<UnitMeetingStats[]>(`${BASE}/locality/${localityId}/stats`, {
    ...config,
    params: { from, to },
  });
  return data ?? [];
}

/** Réunions de la ville sur [from, to] pour le journal PDF consolidé — `attendeeCount` seulement (D-OFF-05). */
export async function listLocalityMeetings(localityId: string, from: string, to: string): Promise<MeetingSummaryLite[]> {
  const { data } = await apiClient.get<any[]>(`${BASE}/locality/${localityId}/meetings`, { params: { from, to } });
  return (data ?? []).map(toMeetingLite);
}

// ─── Étude de l'assemblée (plan 21/10, contrat 02_Contrat_API_Etude.md §4 et §8) ─────────────────
//
// Questionnaire en réunion, programme « Le Message de Bertoua ». Même préfixe que Vie d'assemblée,
// sous `/study/**` parce que `/units` désigne déjà les assemblées ; garde propre depuis l'avenant 03 :
// `@RequiresModule("STUDY")` (D-ETU-28, JP 23/10 — remplace D-ETU-05). Le lien avec le CR passe
// par le catalogue partagé (D-ETU-29) : aucune clé entre séance et réunion. Une unité d'étude est un
// `TeachingModule` (D-ETU-01), une leçon un `TeachingChapter` (D-ETU-02). Les droits viennent DU
// SERVEUR (`leader`, `participant` de chaque réponse) : ne jamais les recalculer ici.
// Points et notes : nombres à 2 décimales au plus (`BigDecimal` côté Java, contrat §1.1).

// Mirrors com.excellence.back.assembly.StudyQuestion / StudySession / StudyCopy / StudyAnswer (enums imbriqués)
export type StudyQuestionType = 'VRAI_FAUX' | 'OUI_NON' | 'CHOIX_UNIQUE' | 'CHOIX_MULTIPLE'
  | 'OUVERTE' | 'PERSONNELLE' | 'EXERCICE' | 'CONSIGNE';
export type StudyAnswerFormat = 'TEXT' | 'YES_NO';
export type StudySessionStatus = 'REPONSES_OUVERTES' | 'CORRECTION' | 'TERMINEE';
/** D-ETU-44 (JP 23/10) : `RATTRAPAGE` = copie d'un absent, répondue seul dans l'app après la séance. */
export type StudyCopySource = 'APP' | 'PAPIER' | 'RATTRAPAGE';
export type StudyVerdict = 'JUSTE' | 'A_PRECISER' | 'A_REVOIR';
export interface StudyOption { key: string; label: string }

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudySessionSummary */
export interface StudySessionSummary {
  id: string;
  unitId: string;
  unitName: string;
  moduleId: string;
  moduleCode: string | null;
  moduleName: string;
  /** D-ETU-25 (JP 21/10) : langue de la version de l'unité étudiée. */
  moduleLanguage: Language;
  chapterId: string;
  lessonNumber: number;
  lessonTitle: string | null;
  status: StudySessionStatus;
  /** RG-ETU-02b : Σ des points des questions notées, figée à l'ouverture. */
  maxScore: number;
  openedAt: string;
  correctionAt: string | null;
  finishedAt: string | null;
  /** Nb de copies (APP + PAPIER) — renseigné pour un dirigeant (sinon 0), et par `/units/{id}/sessions`. */
  copyCount: number;
  /**
   * D-ETU-38/39 (JP 23/10) : première question (de premier niveau) de la plage de la séance.
   * Facultatif : absent d'un serveur antérieur au lot ETU11 (la séance couvre alors toute la leçon).
   */
  firstQuestionNumber?: string | null;
  /** D-ETU-40 (JP 23/10) : dernière question de la plage — null tant que la correction n'a pas fixé la fin. */
  lastQuestionNumber?: string | null;
  /** D-ETU-40 (JP 23/10) : questions de la plage (jusqu'à la fin de la leçon avant la correction). */
  questionCount?: number;
  /**
   * D-HIS-01 (JP 30/11) : séance saisie dans l'historique (créée TERMINEE, notes seules). Absent
   * = false (serveur antérieur au lot HIS) — lire `historical ?? false`.
   */
  historical?: boolean;
  /**
   * D-HL-06 (JP 07/12, contrat 07_12_2026/02 §5.9) : jour de réunion (`YYYY-MM-DD`, clé de fusion hors ligne). Facultatif :
   * absent d'un serveur antérieur au lot OFF-1 (le téléphone le déduit alors de `openedAt`).
   */
  meetingDate?: string | null;
  /** D-HL-07 (JP 07/12) : séance née d'une synchronisation hors ligne. Absent = false. */
  offline?: boolean;
  /** D-HL-07 (JP 07/12) : faux pour une séance « à confirmer » (déclarée par des membres seuls). Absent = true. */
  confirmed?: boolean;
}

/**
 * Mirrors com.excellence.back.assembly.AssemblyDtos.StudyCatchUp — D-ETU-44/45 (JP 23/10) : séance
 * TERMINEE que l'appelant (répondant sans copie) peut encore rattraper seul dans l'app.
 */
export interface StudyCatchUp {
  sessionId: string;
  chapterId: string;
  moduleId: string;
  moduleCode: string | null;
  moduleName: string;
  lessonNumber: number;
  lessonTitle: string | null;
  /** D-ETU-38 / D-ETU-40 (JP 23/10) : plage de la séance (premier niveau) ; null pour une leçon sans question de premier niveau. */
  firstQuestionNumber: string | null;
  lastQuestionNumber: string | null;
  /** Questions de la plage. */
  questionCount: number;
  /** Date de fin de la séance. */
  finishedAt: string;
  /** D-ETU-44 (JP 23/10) : rattrapage commencé (copie RATTRAPAGE non envoyée). */
  started: boolean;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyAssembly */
export interface StudyAssembly {
  unitId: string;
  unitName: string;
  /** D-ETU-24 (JP 21/10) : langue de l'assemblée — référence de la pastille FR / EN (D-ETU-26). */
  language: Language;
  /** D-ETU-07 : DIRIGEANT_UNITE de l'assemblée — pilote la séance. */
  leader: boolean;
  /** D-ETU-06 : répondant (goalUnitId = l'assemblée, tout rôle, ou dirigeant). */
  participant: boolean;
  /** Séance non terminée (RG-ETU-02 : une au plus), ou null. */
  currentSession: StudySessionSummary | null;
  /** D-ETU-44/45 (JP 23/10) : séances à rattraper (« À rattraper ») — absent d'un serveur antérieur. */
  catchUps?: StudyCatchUp[] | null;
  /**
   * D-BER-02 (JP 29/10) : assemblée gratuite de l'appelant (AccessControlService.freeAssemblyId) —
   * vraie aussi pour un simple répondant dont c'est le `goalUnitId`. Absent d'un serveur antérieur.
   */
  free?: boolean;
  /**
   * D-BER-07 (JP 29/10) : écritures de pilotage permises (Commencer, copie papier, ajustement) —
   * `leader && (free || HIERARCHIE_SUIVI || superAdmin)`, calculé PAR LE SERVEUR. Absent = vrai.
   */
  canPilot?: boolean;
  /** D-BER-02 (JP 29/10) : 'HIERARCHIE_SUIVI' quand le dirigeant n'a pas Caleb sur cette assemblée ; null sinon. */
  pilotLock?: 'HIERARCHIE_SUIVI' | null;
  /**
   * RG-BER-05 (JP 29/10) : peut souscrire Caleb. Miroir seulement — le mobile l'IGNORE (D-ABO-13,
   * D-OFF-09 : aucun bouton de paiement).
   */
  canSubscribe?: boolean;
}

/**
 * Mirrors com.excellence.back.assembly.AssemblyDtos.StudyMeResponse — vide pour un compte sans
 * assemblée (niveaux au-dessus, LEADER, SECRETARIAT) : le front montre l'avancement du périmètre.
 */
export interface StudyMeResponse {
  assemblies: StudyAssembly[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyLesson — une leçon = un chapitre ayant ≥ 1 question. */
export interface StudyLesson {
  chapterId: string;
  number: number;
  title: string | null;
  portion: string | null;
  /** H4 : module en mode « parties » — pour l'affichage seulement. */
  partNumber: number | null;
  questionCount: number;
  maxScore: number;
  /**
   * D-ETU-33/34 (JP 23/10) : recommandations au dirigeant (texte brut, D-ETU-37) — renseignées
   * seulement avec `?unitId=` et si l'appelant est dirigeant de l'assemblée ; null sinon.
   */
  leaderNotes?: string | null;
  /** D-ETU-33 (JP 23/10) : « Chaque membre de l'assemblée doit : … » — pour tous ; null = aucune. */
  memberActions?: string[] | null;
  /**
   * D-ETU-49 (JP 23/10, avenant 05 §8) : première question de premier niveau non couverte dans
   * l'assemblée de `?unitId=` (départ par défaut de la prochaine séance, D-ETU-39) ; null si la leçon
   * est entièrement couverte (reprise au début) ou sans `unitId`. Facultatif : absent d'un backend
   * antérieur à ETU11b.
   */
  nextQuestionNumber?: string | null;
  /** D-ETU-49 (JP 23/10) : numéros des questions de premier niveau, dans l'ordre (avec ou sans `unitId`). */
  topLevelNumbers?: string[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyUnit — module actif ayant ≥ 1 question. */
export interface StudyUnit {
  moduleId: string;
  code: string | null;
  name: string;
  bookTitle: string;
  /**
   * D-ETU-25 (JP 21/10) : langue de cette version. Avec `?unitId=`, le catalogue ne renvoie qu'une
   * version par `code` — celle de l'assemblée si elle existe, sinon l'autre (D-ETU-26).
   */
  language: Language;
  orderIndex: number;
  /** Désigne une version ; le prérequis est atteint par `code`, quelle que soit la langue (D-ETU-27). */
  prerequisiteModuleId: string | null;
  /** D-ETU-33/34 (JP 23/10) : présentation de l'unité pour le dirigeant de `?unitId=` ; null sinon. */
  leaderNotes?: string | null;
  lessons: StudyLesson[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyUnitForAssembly — `locked` / `doneChapterIds` par `code` (D-ETU-27). */
export interface StudyUnitForAssembly {
  unit: StudyUnit;
  /** D-ETU-19 : prérequis non atteint dans l'assemblée (false sans `unitId`). */
  locked: boolean;
  /** RG-ETU-17b : leçons ayant une séance TERMINEE dans l'assemblée ([] sans `unitId`). */
  doneChapterIds: string[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyQuestionView */
export interface StudyQuestionView {
  id: string;
  number: string;
  /** RG-ETU-20 : sous-question (6.a) — un seul niveau de profondeur. */
  parentId: string | null;
  statement: string;
  type: StudyQuestionType;
  answerFormat: StudyAnswerFormat | null;
  options: StudyOption[] | null;
  points: number;
  bibleReference: string | null;
  orderIndex: number;
  /** RG-ETU-12 : null tant que masqué (répondant pendant REPONSES_OUVERTES). */
  answerKey: string[] | null;
  /** Idem. */
  expectedAnswer: string | null;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyAnswerView */
export interface StudyAnswerView {
  questionId: string;
  valueText: string | null;
  valueOptions: string[] | null;
  done: boolean;
  /** null : pas encore corrigée (ouverte sans avis = 0 à la note, D-ETU-12). */
  points: number | null;
  verdict: StudyVerdict | null;
  /** Corrigée par RG-ETU-05/06/08. */
  auto: boolean;
  /** RG-ETU-07b : points ajustés par le dirigeant. */
  adjusted: boolean;
  answeredAt: string | null;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyCopyView */
export interface StudyCopyView {
  id: string;
  /** D-HIS-09 (JP 30/11) : null pour une personne sans l'application (`guestId` renseigné). */
  userId: string | null;
  /** D-HIS-09 (JP 30/11) : personne sans l'application (lot JRN) ; null pour un compte. */
  guestId?: string | null;
  /** D-HIS-10 (JP 30/11) : `guestId != null` — absent = false. */
  withoutApp?: boolean;
  displayName: string;
  source: StudyCopySource;
  score: number;
  maxScore: number;
  answers: StudyAnswerView[];
  /** D-ETU-44 (JP 23/10) : envoi d'une copie RATTRAPAGE — null tant qu'elle n'est pas envoyée. */
  submittedAt?: string | null;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudySessionDetail — cible du rafraîchissement ≈ 5 s (D-ETU-23). */
export interface StudySessionDetail {
  session: StudySessionSummary;
  moduleBookTitle: string | null;
  lessonPortion: string | null;
  leader: boolean;
  participant: boolean;
  /**
   * Questions de la PLAGE, par `orderIndex` (D-ETU-40, JP 23/10) : avant la correction, du début de
   * la plage à la fin de la leçon ; après, la plage fixée. Les réponses hors plage n'apparaissent
   * jamais dans `myCopy`.
   */
  questions: StudyQuestionView[];
  /** Copie de l'appelant, ou null (pas encore répondu, ou lecteur de la hiérarchie — H1). */
  myCopy: StudyCopyView | null;
  /** Dirigeant : ouvertes répondues sans avis, toutes copies ; sinon null. */
  pendingReviewCount: number | null;
  /** D-ETU-34 (JP 23/10) : recommandations de l'unité, si `leader` ; null sinon. */
  moduleLeaderNotes?: string | null;
  /** D-ETU-34 (JP 23/10) : recommandations de la leçon, si `leader` ; null sinon. */
  lessonLeaderNotes?: string | null;
  /** D-ETU-36 (JP 23/10) : dirigeant toujours ; autre lecteur seulement à `TERMINEE` ; null sinon. */
  memberActions?: string[] | null;
  /**
   * D-ETU-44/45 (JP 23/10) : l'appelant peut rattraper cette séance maintenant (TERMINEE, répondant
   * sans copie ou copie RATTRAPAGE non envoyée, fenêtre ouverte). Absent d'un serveur antérieur.
   */
  catchUpOpen?: boolean;
  /**
   * RG-BER-13 (D-BER-07, JP 29/10) : l'appelant peut faire les écritures de pilotage de cette séance
   * (copie papier, ajustement / avis) ; faux s'il n'est pas dirigeant. Absent = vrai (serveur antérieur).
   */
  canPilot?: boolean;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudySessionRequest — `POST /study/sessions`. */
export interface StudySessionRequest {
  unitId: string;
  chapterId: string;
  /**
   * D-ETU-39 (JP 23/10) : numéro de premier niveau du point de départ ; absent = première question
   * non encore couverte dans l'assemblée (ou le début si la leçon est entièrement couverte).
   */
  startQuestionNumber?: string | null;
  /** D-HL-06 (JP 07/12) : jour de réunion du téléphone (`meetingDay`) ; absent = calculé par le serveur. */
  meetingDate?: string;
  /** D-HL-10 / cas L21 (JP 07/12) : rejeu idempotent — même `clientId` que l'élément PILOT de repli. */
  clientId?: string;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyCorrectionRequest — corps facultatif. */
export interface StudyCorrectionRequest {
  /** D-ETU-40 (JP 23/10) : « on s'arrête à la question N » (premier niveau) ; absent = la dernière. */
  lastQuestionNumber?: string | null;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyAnswerInput — forme selon le type : contrat §2.3. */
export interface StudyAnswerInput {
  questionId: string;
  valueText?: string | null;
  valueOptions?: string[] | null;
  done?: boolean | null;
  /** D-ETU-11 : horloge du téléphone au moment de la saisie (RG-ETU-04). */
  answeredAt?: string | null;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyAnswersResult */
export interface StudyAnswersResult {
  /** null : lot entièrement ignoré, aucune copie créée (RG-ETU-04b). */
  copy: StudyCopyView | null;
  /** RG-ETU-04 : saisies après `correctionAt + 2 min` — à retirer du brouillon. */
  ignoredQuestionIds: string[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyReviewRequest */
export interface StudyReviewRequest {
  verdict: StudyVerdict;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyCopyResult */
export interface StudyCopyResult {
  id: string;
  /** D-HIS-09 (JP 30/11) : null pour une personne sans l'application — clé de liste = `id`. */
  userId: string | null;
  /** D-HIS-09 (JP 30/11) : personne sans l'application ; null pour un compte. */
  guestId?: string | null;
  /** D-HIS-10 (JP 30/11) : pastille « Sans l'application » — absent = false. */
  withoutApp?: boolean;
  displayName: string;
  source: StudyCopySource;
  score: number;
  maxScore: number;
  /** APP : questions répondues ; PAPIER : 0. */
  answeredCount: number;
  /** D-ETU-46 (JP 23/10) : ouvertes répondues sans avis du dirigeant (copie RATTRAPAGE surtout). */
  pendingReview?: boolean;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyRosterMember — répondant sans copie. */
export interface StudyRosterMember {
  userId: string;
  fullName: string;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudySessionResults */
export interface StudySessionResults {
  session: StudySessionSummary;
  leader: boolean;
  /** Triées par nom. */
  copies: StudyCopyResult[];
  /** Dirigeant seulement (sinon []) — pour « Ajouter une copie papier » (D-ETU-13). */
  withoutCopy: StudyRosterMember[];
  /**
   * D-HIS-09 / 10 (JP 30/11) : personnes sans l'application non archivées de l'assemblée sans copie
   * dans la séance — dirigeant seulement ; absent (serveur antérieur) = [].
   */
  guestsWithoutCopy?: StudyRosterGuest[];
  /** RG-BER-13 (D-BER-07, JP 29/10) : copie papier / ajustement permis ; absent = vrai. */
  canPilot?: boolean;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyCopyDetail — RG-ETU-13 : auteur ou dirigeant. */
export interface StudyCopyDetail {
  session: StudySessionSummary;
  copy: StudyCopyView;
  /** Réponses du manuel incluses (sauf pour l'auteur pendant REPONSES_OUVERTES, RG-ETU-12). */
  questions: StudyQuestionView[];
}

/**
 * Mirrors com.excellence.back.assembly.AssemblyDtos.StudyPaperCopyRequest — D-HIS-09 (JP 30/11) :
 * exactement un de `userId` / `guestId` (sinon 400 STUDY_PERSON_INVALID).
 */
export interface StudyPaperCopyRequest {
  userId?: string;
  guestId?: string;
  score: number;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyScoreRequest */
export interface StudyScoreRequest {
  score: number;
}

/**
 * Mirrors com.excellence.back.assembly.AssemblyDtos.StudyPointsRequest — D-ETU-46 (JP 23/10) :
 * `verdict` facultatif (avis sur une ouverte d'un rattrapage) ; sans `points`, le SERVEUR applique
 * le barème du verdict (jamais calculé ici).
 */
export interface StudyPointsRequest {
  points?: number | null;
  verdict?: StudyVerdict | null;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyLessonProgress — `bestScore`/`maxScore` null si non faite. */
export interface StudyLessonProgress {
  chapterId: string;
  number: number;
  title: string | null;
  done: boolean;
  /**
   * D-ETU-43 (JP 23/10, remplace D-ETU-18 pour une leçon) : Σ des meilleurs points par question
   * parmi les copies des séances TERMINEE — calculée par le serveur.
   */
  bestScore: number | null;
  maxScore: number | null;
  /**
   * RG-ETU-13 : le lien n'est affiché que pour soi ou pour un dirigeant. D-ETU-43 (JP 23/10) : copie
   * la plus récente ayant contribué — peut être null si plusieurs.
   */
  bestCopyId: string | null;
  bestSource: StudyCopySource | null;
  doneAt: string | null;
  /** D-ETU-42/43 (JP 23/10) : questions de premier niveau couvertes (« 20 / 57 questions »). */
  coveredQuestions?: number;
  /** D-ETU-42/43 (JP 23/10) : questions de premier niveau de la leçon. */
  totalQuestions?: number;
}

/**
 * Mirrors com.excellence.back.assembly.AssemblyDtos.StudyModuleProgress — RG-ETU-17. D-ETU-27 (JP
 * 21/10) : les versions d'un même `code` forment UNE ligne (`moduleId` / `name` de la version dans
 * la langue de l'appelant).
 */
export interface StudyModuleProgress {
  moduleId: string;
  code: string | null;
  name: string;
  /** D-ETU-27 : langues où des leçons ont été faites. */
  languages: Language[];
  totalLessons: number;
  lessonsDone: number;
  /** Σ meilleures notes / Σ max des leçons faites. */
  score: number;
  maxScore: number;
  lessons: StudyLessonProgress[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyPersonProgress — D-ETU-10, toutes assemblées confondues. */
export interface StudyPersonProgress {
  /** D-HIS-09 (JP 30/11) : null pour une personne sans l'application (`GET /guests/{id}/progress`). */
  userId: string | null;
  /** D-HIS-09 (JP 30/11) : personne sans l'application ; null pour un compte. */
  guestId?: string | null;
  /** D-HIS-10 (JP 30/11) : absent = false. */
  withoutApp?: boolean;
  fullName: string;
  modules: StudyModuleProgress[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyMemberRow */
export interface StudyMemberRow {
  userId: string;
  fullName: string;
  lessonsDone: number;
  score: number;
  maxScore: number;
}

/**
 * Mirrors com.excellence.back.assembly.AssemblyDtos.StudyUnitModuleProgress — D-ETU-27 (JP 21/10) :
 * versions d'un même `code` regroupées (`moduleId` / `name` de la version dans la langue de l'assemblée).
 */
export interface StudyUnitModuleProgress {
  moduleId: string;
  code: string | null;
  name: string;
  /** D-ETU-27 : langues où des leçons ont été faites. */
  languages: Language[];
  totalLessons: number;
  /** RG-ETU-17b : leçons avec une séance TERMINEE dans l'assemblée. */
  lessonsDone: number;
  lastSessionAt: string | null;
  /** Répondants actuels ∪ comptes ayant une copie ; [] dans la vue d'ensemble. */
  members: StudyMemberRow[];
  /**
   * D-HIS-10 (JP 30/11) : personnes sans l'application de l'assemblée — dirigeant de l'assemblée
   * seulement (sinon []) ; absent (serveur antérieur) = [].
   */
  guests?: StudyGuestRow[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyUnitProgress */
export interface StudyUnitProgress {
  unitId: string;
  unitName: string;
  leader: boolean;
  modules: StudyUnitModuleProgress[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyAssemblyOverview — D-ETU-08 : géographie. */
export interface StudyAssemblyOverview {
  unitId: string;
  unitName: string;
  cityId: string | null;
  cityName: string | null;
  modules: StudyUnitModuleProgress[];
}

/** Codes 422 de l'étude (contrat §7) côté app, traduits sous `study.errors.*`. */
export const STUDY_ERROR_CODES = [
  'STUDY_SESSION_ALREADY_OPEN',
  'STUDY_SESSION_NOT_OPEN',
  'STUDY_SESSION_LOCKED',
  'STUDY_INVALID_TRANSITION',
  'STUDY_SESSION_NOT_CANCELLABLE',
  'STUDY_PREREQUISITE_NOT_MET',
  'STUDY_LESSON_WITHOUT_QUESTIONS',
  'TEACHING_MODULE_INACTIVE',
  'NOT_ASSEMBLY_MEMBER',
  'QUESTION_NOT_IN_LESSON',
  'STUDY_INVALID_ANSWER',
  'STUDY_NOTHING_TO_REVIEW',
  'STUDY_COPY_ALREADY_EXISTS',
  'STUDY_COPY_NOT_PAPER',
  'STUDY_SCORE_OUT_OF_RANGE',
  'STUDY_POINTS_OUT_OF_RANGE',
  // D-ETU-39..45 (JP 23/10, avenant 05 §5)
  'STUDY_QUESTION_INVALID',
  'STUDY_CATCH_UP_CLOSED',
  'STUDY_CATCH_UP_EMPTY',
  // D-ETU-48 (JP 23/10, avenant 05 §8) : copie papier refusée en REPONSES_OUVERTES
  'STUDY_PAPER_COPY_TOO_EARLY',
  // D-HIS-01..09 (JP 30/11, contrat 30_11_2026/04 §5.1.3) : historique et personnes sans l'application
  'STUDY_PERSON_INVALID',
  'STUDY_HISTORY_DUPLICATE_LESSON',
  'STUDY_HISTORY_DATE_INVALID',
  'STUDY_HISTORY_LESSON_ALREADY_DONE',
  'STUDY_HISTORY_DUPLICATE_PERSON',
  'STUDY_SESSION_NOT_HISTORICAL',
  'GUEST_NOT_IN_ASSEMBLY',
  'GUEST_ARCHIVED',
  'UNAUTHORIZED_ACCESS',
  'RESOURCE_NOT_FOUND',
  'MODULE_ACCESS_DENIED',
  // D-HL-01..14 (JP 07/12, contrat 07_12_2026/02 §5.10) : synchronisation hors ligne
  'STUDY_OFFLINE_INVALID_ITEM',
  'STUDY_OFFLINE_DATE_INVALID',
  'STUDY_OFFLINE_SESSION_DELETED',
  'STUDY_OFFLINE_SESSION_MISMATCH',
  'STUDY_OFFLINE_DEFERRED',
  'STUDY_OFFLINE_NOT_PENDING',
];

/** D-HL (JP 07/12) — délai facultatif d'un appel (RG-HL-30 : lecture 8 s, pilotage en ligne 8 s avant repli). */
export interface StudyCallOptions {
  timeout?: number;
}

/** Code machine d'une erreur axios (`response.data.error`, contrat §7), null sans réponse. */
export function studyErrorCode(e: any): string | null {
  const code = e?.response?.data?.error;
  return typeof code === 'string' ? code : null;
}

/**
 * Message d'une erreur de l'étude : pas de réseau, puis traduction du code connu, puis `message`
 * du serveur (contrat §7 : « les fronts traduisent chaque code et retombent sur `message` »).
 */
export function studyErrorMessage(e: any, t: (key: string, options?: any) => string): string {
  if (!e?.response) return t('study.errors.offline');
  const code = studyErrorCode(e);
  if (code && STUDY_ERROR_CODES.includes(code)) return t(`study.errors.${code}`);
  return e.response.data?.message ?? t('study.errors.generic');
}

const STUDY = `${BASE}/study`;

/** §4.1 — accueil de la tuile (tout compte). */
export async function getStudyMe(): Promise<StudyMeResponse> {
  const { data } = await apiClient.get<StudyMeResponse>(`${STUDY}/me`);
  return { assemblies: data?.assemblies ?? [] };
}

/** §4.2 — unités actives ; avec `unitId`, état pour l'assemblée (verrou D-ETU-19, leçons faites). */
export async function getStudyCatalog(unitId?: string, opts?: StudyCallOptions): Promise<StudyUnitForAssembly[]> {
  const { data } = await apiClient.get<StudyUnitForAssembly[]>(`${STUDY}/catalog`, {
    params: unitId ? { unitId } : undefined,
    ...(opts?.timeout ? { timeout: opts.timeout } : {}),
  });
  return data ?? [];
}

/**
 * §4.3 — Commencer (dirigeant, D-ETU-07). D-ETU-39 (JP 23/10) : `startQuestionNumber` absent = défaut
 * du serveur (première question non couverte) ; inconnu ou sous-question → 422 STUDY_QUESTION_INVALID.
 */
export async function openStudySession(
  unitId: string,
  chapterId: string,
  startQuestionNumber?: string | null,
  // D-HL-06 / D-HL-10 (JP 07/12, contrat 07_12_2026/02 §7.5.2) : jour de réunion du téléphone, `clientId` du repli
  // sur la file (cas L21 : le rejeu renvoie la même séance), délai court avant ce repli.
  opts?: { meetingDate?: string; clientId?: string; timeout?: number },
): Promise<StudySessionDetail> {
  const body: StudySessionRequest = { unitId, chapterId };
  if (startQuestionNumber) body.startQuestionNumber = startQuestionNumber;
  if (opts?.meetingDate) body.meetingDate = opts.meetingDate;
  if (opts?.clientId) body.clientId = opts.clientId;
  const { data } = await apiClient.post<StudySessionDetail>(
    `${STUDY}/sessions`,
    body,
    opts?.timeout ? { timeout: opts.timeout } : undefined,
  );
  return data;
}

/**
 * §4.3 — Passer à la correction (REPONSES_OUVERTES → CORRECTION). D-ETU-40 (JP 23/10) :
 * `lastQuestionNumber` = « on s'arrête à la question N » ; absent = la dernière de la leçon (corps omis).
 */
export async function startStudyCorrection(
  id: string,
  lastQuestionNumber?: string | null,
  opts?: StudyCallOptions,
): Promise<StudySessionDetail> {
  const body: StudyCorrectionRequest | undefined = lastQuestionNumber ? { lastQuestionNumber } : undefined;
  const { data } = await apiClient.post<StudySessionDetail>(
    `${STUDY}/sessions/${id}/correction`,
    body,
    opts?.timeout ? { timeout: opts.timeout } : undefined,
  );
  return data;
}

/**
 * D-ETU-44 (JP 23/10) — « Envoyer ma copie » de rattrapage : le serveur corrige les fermées, pose
 * `submittedAt` et calcule la note. Rien à envoyer → STUDY_CATCH_UP_EMPTY ; fenêtre fermée →
 * STUDY_CATCH_UP_CLOSED. Le corps de la réponse n'est pas lu : l'écran relit la séance (§4.4).
 */
export async function submitStudyCatchUp(id: string): Promise<void> {
  await apiClient.post(`${STUDY}/sessions/${id}/catch-up/submit`);
}

/** §4.3 — Terminer (REPONSES_OUVERTES | CORRECTION → TERMINEE). */
export async function finishStudySession(id: string, opts?: StudyCallOptions): Promise<StudySessionDetail> {
  const { data } = await apiClient.post<StudySessionDetail>(
    `${STUDY}/sessions/${id}/finish`,
    undefined,
    opts?.timeout ? { timeout: opts.timeout } : undefined,
  );
  return data;
}

/**
 * D-HL-07 / RG-HL-13 (JP 07/12, contrat 07_12_2026/02 §5.7.1) — confirmer une séance « à confirmer » (déclarée hors
 * ligne par des membres seuls) : pilote seulement ; 422 STUDY_OFFLINE_NOT_PENDING si elle ne l'est plus. En ligne
 * seulement (§7.10).
 */
export async function confirmOfflineStudySession(
  id: string,
  body?: { firstQuestionNumber?: string; lastQuestionNumber?: string },
): Promise<StudySessionDetail> {
  const { data } = await apiClient.post<StudySessionDetail>(`${STUDY}/sessions/${id}/confirm`, body ?? {});
  return data;
}

/** D-HL-07 (JP 07/12, §5.7.2) — supprimer une séance « à confirmer » et les copies des membres (pilote, en ligne). */
export async function deleteOfflineStudySession(id: string): Promise<void> {
  await apiClient.delete(`${STUDY}/sessions/${id}/offline`);
}

/** §4.3 / D-ETU-22 — Annuler (REPONSES_OUVERTES seulement) : séance, copies et réponses supprimées. */
export async function cancelStudySession(id: string): Promise<void> {
  await apiClient.delete(`${STUDY}/sessions/${id}`);
}

/** §4.4 — détail (lecteur). */
export async function getStudySession(id: string, opts?: StudyCallOptions): Promise<StudySessionDetail> {
  const { data } = await apiClient.get<StudySessionDetail>(
    `${STUDY}/sessions/${id}`,
    opts?.timeout ? { timeout: opts.timeout } : undefined,
  );
  return data;
}

/** §4.5 / D-ETU-11 — envoi du lot du brouillon ; idempotent (upsert par question). */
export async function putMyStudyAnswers(id: string, answers: StudyAnswerInput[]): Promise<StudyAnswersResult> {
  const { data } = await apiClient.put<StudyAnswersResult>(`${STUDY}/sessions/${id}/my-answers`, { answers });
  return { copy: data?.copy ?? null, ignoredQuestionIds: data?.ignoredQuestionIds ?? [] };
}

/** §4.5 / RG-ETU-07 — avis sur une ouverte de la copie du compte connecté (CORRECTION). */
export async function reviewMyStudyAnswer(
  id: string,
  questionId: string,
  verdict: StudyVerdict,
): Promise<StudyCopyView> {
  const body: StudyReviewRequest = { verdict };
  const { data } = await apiClient.post<StudyCopyView>(
    `${STUDY}/sessions/${id}/my-answers/${questionId}/review`,
    body,
  );
  return data;
}

/** §4.6 — résultats d'une séance (lecteur). */
export async function getStudyResults(id: string, opts?: StudyCallOptions): Promise<StudySessionResults> {
  const { data } = await apiClient.get<StudySessionResults>(`${STUDY}/sessions/${id}/results`, {
    ...(opts?.timeout ? { timeout: opts.timeout } : {}),
  });
  return data;
}

/**
 * §4.6 / D-ETU-13 — copie papier, même séance terminée (dirigeant). D-ETU-48 (JP 23/10) : à partir de
 * CORRECTION seulement (plage fixée) — en REPONSES_OUVERTES → 422 STUDY_PAPER_COPY_TOO_EARLY.
 */
export async function addStudyPaperCopy(id: string, payload: StudyPaperCopyRequest): Promise<StudyCopyResult> {
  const { data } = await apiClient.post<StudyCopyResult>(`${STUDY}/sessions/${id}/paper-copies`, payload);
  return data;
}

/** §4.6 — modifier la note d'une copie PAPIER (D-ETU-48 : refusé en REPONSES_OUVERTES, STUDY_PAPER_COPY_TOO_EARLY). */
export async function updateStudyPaperCopy(copyId: string, score: number): Promise<StudyCopyResult> {
  const body: StudyScoreRequest = { score };
  const { data } = await apiClient.patch<StudyCopyResult>(`${STUDY}/copies/${copyId}`, body);
  return data;
}

/** §4.6 — supprimer une copie PAPIER. */
export async function deleteStudyPaperCopy(copyId: string): Promise<void> {
  await apiClient.delete(`${STUDY}/copies/${copyId}`);
}

/** §4.6 / RG-ETU-13 — contenu d'une copie (auteur, dirigeant de l'assemblée). */
export async function getStudyCopy(copyId: string): Promise<StudyCopyDetail> {
  const { data } = await apiClient.get<StudyCopyDetail>(`${STUDY}/copies/${copyId}`);
  return data;
}

/**
 * §4.6 / RG-ETU-07b — ajuster les points d'une question notée (dirigeant, à tout moment).
 * D-ETU-46 (JP 23/10) : ou poser un avis (`verdict`) sur une ouverte d'un rattrapage — le serveur
 * en déduit les points.
 */
export async function adjustStudyAnswer(
  copyId: string,
  questionId: string,
  change: StudyPointsRequest,
): Promise<StudyCopyDetail> {
  const body: StudyPointsRequest = change;
  const { data } = await apiClient.patch<StudyCopyDetail>(`${STUDY}/copies/${copyId}/answers/${questionId}`, body);
  return data;
}

/** §4.7 — séances d'une assemblée, plus récentes d'abord ; `year` absent = toutes. */
export async function listStudySessions(unitId: string, year?: number): Promise<StudySessionSummary[]> {
  const { data } = await apiClient.get<StudySessionSummary[]>(`${STUDY}/units/${unitId}/sessions`, {
    params: year != null ? { year } : undefined,
  });
  return data ?? [];
}

/** §4.8 — avancement d'une assemblée, par membre. */
export async function getStudyUnitProgress(
  unitId: string,
  moduleId?: string,
  opts?: StudyCallOptions,
): Promise<StudyUnitProgress> {
  const { data } = await apiClient.get<StudyUnitProgress>(`${STUDY}/units/${unitId}/progress`, {
    params: moduleId ? { moduleId } : undefined,
    ...(opts?.timeout ? { timeout: opts.timeout } : {}),
  });
  return data;
}

/** §4.8 / D-ETU-08 — vue d'ensemble des assemblées visibles (niveaux au-dessus). */
export async function getStudyProgressOverview(
  moduleId?: string,
  opts?: StudyCallOptions,
): Promise<StudyAssemblyOverview[]> {
  const { data } = await apiClient.get<StudyAssemblyOverview[]>(`${STUDY}/progress`, {
    params: moduleId ? { moduleId } : undefined,
    ...(opts?.timeout ? { timeout: opts.timeout } : {}),
  });
  return data ?? [];
}

/** §4.8 / D-ETU-10 — Ma progression. */
export async function getMyStudyProgress(opts?: StudyCallOptions): Promise<StudyPersonProgress> {
  const { data } = await apiClient.get<StudyPersonProgress>(`${STUDY}/me/progress`, { ...(opts?.timeout ? { timeout: opts.timeout } : {}) });
  return data;
}

/** §4.8 — progression d'un membre (dirigeant ou lecteur de son assemblée courante). */
export async function getMemberStudyProgress(userId: string, opts?: StudyCallOptions): Promise<StudyPersonProgress> {
  const { data } = await apiClient.get<StudyPersonProgress>(`${STUDY}/members/${userId}/progress`, { ...(opts?.timeout ? { timeout: opts.timeout } : {}) });
  return data;
}

// ─── Historique et personnes sans l'application — lot HIS (JP 30/11, contrat 30_11_2026/04) ─────
// D-HIS-01 (JP 30/11) : une leçon déjà faite = une séance « historique » créée TERMINEE, couvrant
// toute la leçon, avec une copie PAPIER (note seule) par personne notée. Écritures de PILOTAGE
// (requirePilot, D-BER-02 / 06) : 403 enrichi HIERARCHIE_SUIVI → CalebAssemblyLock, jamais un toast.

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyHistoryScore — exactement un de userId / guestId (RG-HIS-07). */
export interface StudyHistoryScore { userId?: string; guestId?: string; score: number }
/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyHistoryLesson — date locale YYYY-MM-DD (RG-HIS-05). */
export interface StudyHistoryLesson { chapterId: string; date: string; scores: StudyHistoryScore[] }
/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyHistoryRequest — 1 à 30 leçons (RG-HIS-01). */
export interface StudyHistoryRequest { lessons: StudyHistoryLesson[] }
/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyHistoryResult */
export interface StudyHistoryResult { unitId: string; sessions: StudySessionSummary[] }
/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyRosterGuest */
export interface StudyRosterGuest { guestId: string; fullName: string; kind: AssemblyGuestKind }
/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyHistoryPeople */
export interface StudyHistoryPeople { members: StudyRosterMember[]; guests: StudyRosterGuest[] }
/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyGuestRow */
export interface StudyGuestRow {
  guestId: string; fullName: string; kind: AssemblyGuestKind; archived: boolean;
  lessonsDone: number; score: number | null; maxScore: number | null;
}

/** D-HIS-01..07 (JP 30/11) — `POST /units/{unitId}/history` : saisie atomique (§5.1). */
export async function recordStudyHistory(unitId: string, body: StudyHistoryRequest): Promise<StudyHistoryResult> {
  const { data } = await apiClient.post<StudyHistoryResult>(`${STUDY}/units/${unitId}/history`, body);
  return { unitId: data?.unitId ?? unitId, sessions: data?.sessions ?? [] };
}

/** D-HIS-04 (JP 30/11) — `GET /units/{unitId}/history/people` : comptes répondants + personnes sans l'application. */
export async function getStudyHistoryPeople(unitId: string, opts?: StudyCallOptions): Promise<StudyHistoryPeople> {
  const { data } = await apiClient.get<StudyHistoryPeople>(`${STUDY}/units/${unitId}/history/people`, {
    ...(opts?.timeout ? { timeout: opts.timeout } : {}),
  });
  return { members: data?.members ?? [], guests: data?.guests ?? [] };
}

/** D-HIS-08 (JP 30/11) — `DELETE /sessions/{id}/history` : séance historique seulement (sinon 422 STUDY_SESSION_NOT_HISTORICAL). */
export async function deleteHistoricalStudySession(sessionId: string): Promise<void> {
  await apiClient.delete(`${STUDY}/sessions/${sessionId}/history`);
}

/** D-HIS-10 (JP 30/11) — `GET /guests/{guestId}/progress` : dirigeants de l'assemblée seulement. */
export async function getGuestStudyProgress(guestId: string, opts?: StudyCallOptions): Promise<StudyPersonProgress> {
  const { data } = await apiClient.get<StudyPersonProgress>(`${STUDY}/guests/${guestId}/progress`, { ...(opts?.timeout ? { timeout: opts.timeout } : {}) });
  return data;
}

// ---------------------------------------------------------------------------------------------
// Suivi de l'étude à l'échelle de la VILLE — lot « pro-plan » (contrat 27/10 §7.2 → §7.6, §10.4).
// D-ETU-53 (JP 27/10) : lecture seule, pour les responsables de la ville (D-ABO-21) ; le code de
// droit ETUDE_SUIVI est vérifié PAR VILLE par le serveur (403 MODULE_ACCESS_DENIED enrichi, §3).
// D-ETU-55 : aucune de ces routes ne porte le texte d'une réponse (jamais de PERSONNELLE).
// Pas d'export sur l'app (contrat §12.2 : CSV / PDF sur le web seulement).
// ---------------------------------------------------------------------------------------------

// Mirrors com.excellence.back.assembly.AssemblyDtos.StudyLocality* (contrat 27/10 §7)
/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyMemberStatus */
export type StudyMemberStatus = 'TAUGHT' | 'NOT_TAUGHT' | 'MISSED';

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyLocalitySummary */
export interface StudyLocalitySummary {
  localityId: string;
  localityName: string;
  /** ETUDE_SUIVI actif sur la ville (cadenas sinon, contrat §9.3). */
  entitled: boolean;
  /** RG-ABO-22 — ne sert sur l'app qu'à choisir le texte du verrou (aucun paiement, D-ABO-13). */
  canSubscribe: boolean;
  assemblyCount: number;
  /**
   * D-ESS-10 / RG-ESS-19 (JP 30/11) — l'essai Néhémie d'un an peut être activé sur cette ville par
   * l'appelant (serveur seul). Absent = false. Miroir de parité : l'app décide d'après
   * `GET /entitlements?nodeId=` (avenant 02 §6.2).
   */
  trialAvailable?: boolean;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyLocalityLesson */
export interface StudyLocalityLesson {
  number: number;
  title: string;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyLocalityModule */
export interface StudyLocalityModule {
  moduleId: string;
  code: string | null;
  name: string;
  totalLessons: number;
  lessons: StudyLocalityLesson[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyLocalityAssemblyModule */
export interface StudyLocalityAssemblyModule {
  moduleId: string;
  /** D-ETU-42 — leçons faites par l'assemblée. */
  lessonsDone: number;
  doneLessonNumbers: number[];
  lastSessionAt: string | null;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyLocalityAssembly */
export interface StudyLocalityAssembly {
  unitId: string;
  unitName: string;
  memberCount: number;
  lastSessionAt: string | null;
  modules: StudyLocalityAssemblyModule[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyLocalityOverview */
export interface StudyLocalityOverview {
  localityId: string;
  localityName: string;
  modules: StudyLocalityModule[];
  assemblies: StudyLocalityAssembly[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyMissedLesson */
export interface StudyMissedLesson {
  moduleId: string;
  number: number;
  title: string;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyLocalityMember */
export interface StudyLocalityMember {
  userId: string;
  fullName: string;
  unitId: string;
  unitName: string;
  /** Au moins une copie comptée dans une séance TERMINEE (D-ETU-53). */
  taught: boolean;
  lessonsDone: number;
  totalLessons: number;
  /** Leçons faites par son assemblée (D-ETU-42) qu'il n'a pas faites (D-ETU-43). */
  missedLessons: StudyMissedLesson[];
  /** RG-ETU-17 / D-ETU-43 — calculées par le serveur, null si aucune leçon faite. */
  score: number | null;
  maxScore: number | null;
  lastDoneAt: string | null;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyLocalityMonth */
export interface StudyLocalityMonth {
  /** "YYYY-MM" */
  month: string;
  sessionCount: number;
  copyCount: number;
  taughtMemberCount: number;
  averagePercent: number | null;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyLocalityStats */
export interface StudyLocalityStats {
  localityId: string;
  localityName: string;
  from: string;
  to: string;
  assemblyCount: number;
  activeAssemblyCount: number;
  memberCount: number;
  taughtMemberCount: number;
  sessionCount: number;
  lessonsDoneCount: number;
  copyCount: number;
  averagePercent: number | null;
  months: StudyLocalityMonth[];
}

/**
 * §7.2 — villes dont l'appelant est lecteur (D-ABO-21). `[]` pour un membre ou un dirigeant d'unité :
 * c'est le signal qui masque l'entrée « Suivi de la ville » (RG-ABO-22).
 */
export async function listStudyLocalities(config?: AxiosRequestConfig): Promise<StudyLocalitySummary[]> {
  const { data } = await apiClient.get<StudyLocalitySummary[]>(`${STUDY}/localities`, config);
  return data ?? [];
}

/** §7.4 — avancement des assemblées de la ville, par unité × leçon. */
export async function getStudyLocalityOverview(
  localityId: string,
  moduleId?: string,
  config?: AxiosRequestConfig,
): Promise<StudyLocalityOverview> {
  const { data } = await apiClient.get<StudyLocalityOverview>(`${STUDY}/locality/${localityId}/overview`, {
    ...config,
    params: moduleId ? { moduleId } : undefined,
  });
  return { ...data, modules: data?.modules ?? [], assemblies: data?.assemblies ?? [] };
}

/** §7.5 — membres de la ville (enseignés / non enseignés / leçons manquées). */
export async function listStudyLocalityMembers(
  localityId: string,
  params?: { status?: StudyMemberStatus; moduleId?: string; unitId?: string },
  config?: AxiosRequestConfig,
): Promise<StudyLocalityMember[]> {
  const query: Record<string, string> = {};
  if (params?.status) query.status = params.status;
  if (params?.moduleId) query.moduleId = params.moduleId;
  if (params?.unitId) query.unitId = params.unitId;
  const { data } = await apiClient.get<StudyLocalityMember[]>(`${STUDY}/locality/${localityId}/members`, {
    ...config,
    params: query,
  });
  return data ?? [];
}

/** §7.6 — statistiques de la ville sur une période (`YYYY-MM-DD`, défauts du serveur). */
export async function getStudyLocalityStats(
  localityId: string,
  params?: { from?: string; to?: string; moduleId?: string },
  config?: AxiosRequestConfig,
): Promise<StudyLocalityStats> {
  const query: Record<string, string> = {};
  if (params?.from) query.from = params.from;
  if (params?.to) query.to = params.to;
  if (params?.moduleId) query.moduleId = params.moduleId;
  const { data } = await apiClient.get<StudyLocalityStats>(`${STUDY}/locality/${localityId}/stats`, {
    ...config,
    params: query,
  });
  return { ...data, months: data?.months ?? [] };
}

// ---------------------------------------------------------------------------------------------
// « Le Message de Bertoua » dans la HIÉRARCHIE — plan personnel `DIRIGEANT_HIERARCHIE` (JP 27/10).
// Périmètre = la CHAÎNE de leadership de l'appelant (même calcul que `GET /leaders/hierarchy` :
// SUBTREE pour un dirigeant, MINISTRY pour superAdmin / LEADER / SECRETARIAT), jamais la géographie.
// Code de droit HIERARCHIE_SUIVI vérifié par le serveur (403 MODULE_ACCESS_DENIED enrichi sinon).
// Mêmes définitions que la vue de ville (D-ETU-53, D-ETU-42, D-ETU-43) ; aucune réponse, aucun nom
// de membre, aucun contenu PERSONNELLE (D-ETU-55).
// ---------------------------------------------------------------------------------------------

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyHierarchyUnit */
export interface StudyHierarchyUnit {
  unitId: string;
  unitName: string;
  cityName: string | null;
  leaderName: string | null;
  /** Dirigeants de la chaîne entre l'appelant et l'assemblée, du plus haut au plus bas. */
  supervisorChain: string[];
  memberCount: number;
  /** D-ETU-53 — au moins une copie comptée dans une séance TERMINEE. */
  taughtCount: number;
  notTaughtCount: number;
  /** D-ETU-42 — leçons faites par l'assemblée (tous modules du `modules` de la réponse). */
  doneLessonIds: string[];
  /** D-ETU-43 — moyenne des notes en %, calculée par le serveur ; null sans note. */
  averageScorePercent: number | null;
  lastSessionDate: string | null;
}

/** Leçon d'un module de `StudyHierarchyOverview.modules`. */
export interface StudyHierarchyLesson {
  id: string;
  number: number | null;
  title: string;
}

/** Module de `StudyHierarchyOverview.modules`. */
export interface StudyHierarchyModule {
  id: string;
  code: string | null;
  name: string;
  lessons: StudyHierarchyLesson[];
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyHierarchyOverview */
export interface StudyHierarchyOverview {
  units: StudyHierarchyUnit[];
  modules: StudyHierarchyModule[];
}

/** Mois de `StudyHierarchyStats.monthly`. */
export interface StudyHierarchyMonth {
  /** "yyyy-MM" */
  month: string;
  sessionsFinished: number;
  membersTaught: number;
}

/** Mirrors com.excellence.back.assembly.AssemblyDtos.StudyHierarchyStats */
export interface StudyHierarchyStats {
  sessionsFinished: number;
  lessonsDone: number;
  membersTaught: number;
  averageScorePercent: number | null;
  monthly: StudyHierarchyMonth[];
}

/** `GET /study/hierarchy/overview[?moduleId]` — avancement des assemblées de ma chaîne. */
export async function getStudyHierarchyOverview(moduleId?: string, config?: AxiosRequestConfig): Promise<StudyHierarchyOverview> {
  const { data } = await apiClient.get<StudyHierarchyOverview>(`${STUDY}/hierarchy/overview`, {
    ...config,
    params: moduleId ? { moduleId } : undefined,
  });
  return {
    units: (data?.units ?? []).map((u) => ({
      ...u,
      supervisorChain: u.supervisorChain ?? [],
      doneLessonIds: u.doneLessonIds ?? [],
    })),
    modules: (data?.modules ?? []).map((m) => ({ ...m, lessons: m.lessons ?? [] })),
  };
}

/** `GET /study/hierarchy/stats?from&to` — séances TERMINEE de la période (Europe/Paris, ≤ 731 j). */
export async function getStudyHierarchyStats(
  from: string,
  to: string,
  config?: AxiosRequestConfig,
): Promise<StudyHierarchyStats> {
  const { data } = await apiClient.get<StudyHierarchyStats>(`${STUDY}/hierarchy/stats`, { ...config, params: { from, to } });
  return { ...data, monthly: data?.monthly ?? [] };
}

// ─── Enseignements individuels — lot « FIN » (JP 06/11, contrat `06_11_2026/02_Contrat_API_Enseignement.md`) ───
//
// D-FIN-01 / D-FIN-02 (JP 06/11) : un enseignement EST un module `PERSONAL`, chacun seul à son rythme, gratuit pour tout
// compte rattaché (403 `TEACHING_JOIN_REQUIRED` sinon). D-FIN-13 (JP 06/11) : le parcours suit les CHAPITRES du livre.
// Aucun `@RequiresModule` côté serveur, aucun « CMCI » ici : un ministère voit l'enseignement parce qu'il a du contenu.
// Suivi : Caleb = axe CHAÎNE (`HIERARCHIE_SUIVI`, droit personnel) ; Néhémie = axe GÉOGRAPHIE (`ENSEIGNEMENT_SUIVI`, droit
// de ville) — jamais mélangés. Miroirs identiques au web (`web/src/services/assemblyApi.ts`, contrat §10.1).

/** D-FIN-13 (JP 06/11). Mirrors com.excellence.back.assembly.TeachingChapter.Run */
export interface TeachingRun {
  text: string;
  bold?: boolean | null;
  italic?: boolean | null;
}

/** Mirrors com.excellence.back.assembly.TeachingChapter.Block — texte brut, aucun HTML interprété. */
export interface TeachingBlock {
  type: 'h2' | 'h3' | 'p' | 'verse' | 'list';
  runs?: TeachingRun[] | null;
  reference?: string | null;
  items?: TeachingRun[][] | null;
}

/** Mirrors com.excellence.back.assembly.TeachingDtos.TeachingVideoRef — null sur le chapitre si la vidéo n'est pas publiée. */
export interface TeachingVideoRef {
  id: string;
  title: string;
  durationSeconds: number | null;
  posterUrl: string | null;
}

/** Mirrors com.excellence.back.assembly.TeachingDtos.TeachingMyProgress — `position` = index du bloc. */
export interface TeachingMyProgress {
  position: number;
  lastOpenedAt: string;
  completedAt: string | null;
}

/** Mirrors com.excellence.back.assembly.TeachingDtos.TeachingCourseSummary */
export interface TeachingCourseSummary {
  id: string;
  name: string;
  bookTitle: string;
  author: string | null;
  description: string | null;
  language: Language;
  publishedAt: string | null;
  /** Tous les chapitres, « à venir » compris. */
  chapterCount: number;
  /** Chapitres disponibles (D-FIN-14). */
  totalCount: number;
  completedCount: number;
  nextChapterId: string | null;
  nextChapterNumber: number | null;
  nextChapterTitle: string | null;
  /** null = pas commencé. */
  lastActivityAt: string | null;
}

/** Mirrors com.excellence.back.assembly.TeachingDtos.TeachingPartView */
export interface TeachingPartView {
  id: string;
  number: number;
  title: string | null;
  orderIndex: number;
}

/** Mirrors com.excellence.back.assembly.TeachingDtos.TeachingChapterSummary */
export interface TeachingChapterSummary {
  id: string;
  partId: string | null;
  number: number;
  title: string | null;
  orderIndex: number;
  /** D-FIN-14 (JP 06/11) : false = « Contenu à venir », ne s'ouvre pas. */
  available: boolean;
  readingMinutes: number | null;
  video: TeachingVideoRef | null;
  progress: TeachingMyProgress | null;
}

/** Mirrors com.excellence.back.assembly.TeachingDtos.TeachingCourseDetail */
export interface TeachingCourseDetail {
  id: string;
  name: string;
  bookTitle: string;
  author: string | null;
  description: string | null;
  language: Language;
  publishedAt: string | null;
  parts: TeachingPartView[];
  chapters: TeachingChapterSummary[];
  nextChapterId: string | null;
  completedCount: number;
  totalCount: number;
  lastActivityAt: string | null;
  /** Droit d'afficher « Voir l'avancement de mes membres », décidé par le serveur (contrat §5.3). */
  leaderBlock: boolean;
}

/** Mirrors com.excellence.back.assembly.TeachingDtos.TeachingChapterContent */
export interface TeachingChapterContent {
  id: string;
  moduleId: string;
  moduleName: string;
  partId: string | null;
  partNumber: number | null;
  partTitle: string | null;
  number: number;
  title: string | null;
  summary: string | null;
  readingMinutes: number;
  blocks: TeachingBlock[];
  video: TeachingVideoRef | null;
  progress: TeachingMyProgress | null;
  /** Chapitre disponible suivant dans l'ordre du livre, null sur le dernier. */
  followingChapterId: string | null;
}

/** Mirrors com.excellence.back.assembly.TeachingDtos.TeachingLeaderSummary — gratuit, totaux seuls, aucun nom. */
export interface TeachingLeaderSummary {
  startedCount: number;
  memberCount: number;
  canSeeDetails: boolean;
}

/** Mirrors com.excellence.back.assembly.TeachingDtos.TeachingMemberProgress */
export interface TeachingMemberProgress {
  userId: string;
  fullName: string;
  completedCount: number;
  totalCount: number;
  lastActivityAt: string | null;
}

/** Mirrors com.excellence.back.assembly.TeachingDtos.TeachingHierarchyUnit */
export interface TeachingHierarchyUnit {
  unitId: string;
  unitName: string;
  cityName: string | null;
  leaderName: string | null;
  members: TeachingMemberProgress[];
}

/** Mirrors com.excellence.back.assembly.TeachingDtos.TeachingHierarchyProgress — axe CHAÎNE, HIERARCHIE_SUIVI (D-FIN-03). */
export interface TeachingHierarchyProgress {
  moduleId: string;
  totalCount: number;
  units: TeachingHierarchyUnit[];
}

/** Mirrors com.excellence.back.assembly.TeachingDtos.TeachingLocalityMember */
export interface TeachingLocalityMember extends TeachingMemberProgress {
  unitId: string | null;
  unitName: string | null;
}

/** Mirrors com.excellence.back.assembly.TeachingDtos.TeachingLocalityProgress — axe GÉOGRAPHIE, ENSEIGNEMENT_SUIVI (D-FIN-08). */
export interface TeachingLocalityProgress {
  moduleId: string;
  localityId: string;
  localityName: string;
  totalCount: number;
  members: TeachingLocalityMember[];
}

/** Mirrors com.excellence.back.storage.PresignedUrl (`TeachingVideoPlay` du contrat, même forme) — lien de 15 min. */
export interface TeachingVideoPlay {
  url: string;
  expiresAt: string;
}

const TEACHING = `${BASE}/teaching`;

/** Un vidage de la file d'avancement porte le jeton du compte de la file (comme `eventQueue`, voir `apiClient`). */
const withToken = (token?: string | null) => (token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);

/** `GET /courses` — modules `PERSONAL` actifs du ministère ayant au moins un chapitre disponible. */
export async function listTeachingCourses(): Promise<TeachingCourseSummary[]> {
  const { data } = await apiClient.get<TeachingCourseSummary[]>(`${TEACHING}/courses`);
  return data ?? [];
}

/** `GET /courses/{id}` — parties et chapitres à plat, mon avancement, chapitre à reprendre. */
export async function getTeachingCourse(id: string): Promise<TeachingCourseDetail> {
  const { data } = await apiClient.get<TeachingCourseDetail>(`${TEACHING}/courses/${id}`);
  return { ...data, parts: data?.parts ?? [], chapters: data?.chapters ?? [] };
}

/** `GET /chapters/{id}` — lecture seule : l'ouverture s'enregistre par `PUT …/progress` (contrat §5.4). */
export async function getTeachingChapter(id: string): Promise<TeachingChapterContent> {
  const { data } = await apiClient.get<TeachingChapterContent>(`${TEACHING}/chapters/${id}`);
  return { ...data, blocks: data?.blocks ?? [] };
}

/** `PUT /chapters/{id}/progress` — idempotent ; une position au-delà du dernier bloc est bornée, jamais refusée. */
export async function putTeachingProgress(
  id: string,
  position: number,
  token?: string | null,
): Promise<TeachingMyProgress> {
  const { data } = await apiClient.put<TeachingMyProgress>(
    `${TEACHING}/chapters/${id}/progress`,
    { position },
    withToken(token),
  );
  return data;
}

/** `PUT /chapters/{id}/complete` — « J'ai terminé », idempotent. */
export async function completeTeachingChapter(id: string, token?: string | null): Promise<TeachingMyProgress> {
  const { data } = await apiClient.put<TeachingMyProgress>(
    `${TEACHING}/chapters/${id}/complete`,
    undefined,
    withToken(token),
  );
  return data;
}

/** `DELETE /chapters/{id}/complete` — annule « J'ai terminé ». */
export async function uncompleteTeachingChapter(id: string, token?: string | null): Promise<void> {
  await apiClient.delete(`${TEACHING}/chapters/${id}/complete`, withToken(token));
}

/** `GET /courses/{id}/leader-summary` — totaux de l'assemblée du dirigeant, sans aucun nom (P-FIN-1). */
export async function getTeachingLeaderSummary(id: string): Promise<TeachingLeaderSummary> {
  const { data } = await apiClient.get<TeachingLeaderSummary>(`${TEACHING}/courses/${id}/leader-summary`);
  return data;
}

/** `GET /courses/{id}/hierarchy` — Caleb ; sans droit, 403 `MODULE_ACCESS_DENIED` / HIERARCHIE_SUIVI → verrou. */
export async function getTeachingHierarchy(id: string, config?: AxiosRequestConfig): Promise<TeachingHierarchyProgress> {
  const { data } = await apiClient.get<TeachingHierarchyProgress>(`${TEACHING}/courses/${id}/hierarchy`, config);
  return { ...data, units: (data?.units ?? []).map((u) => ({ ...u, members: u.members ?? [] })) };
}

/** `GET /localities` — Néhémie : villes dont le compte est lecteur. `[]` masque l'entrée, jamais de 403. */
export async function listTeachingLocalities(config?: AxiosRequestConfig): Promise<AssemblyLocality[]> {
  const { data } = await apiClient.get<AssemblyLocality[]>(`${TEACHING}/localities`, config);
  return data ?? [];
}

/** `GET /courses/{id}/locality/{localityId}` — Néhémie ; sans droit, 403 `MODULE_ACCESS_DENIED` / ENSEIGNEMENT_SUIVI → verrou. */
export async function getTeachingLocality(id: string, localityId: string): Promise<TeachingLocalityProgress> {
  const { data } = await apiClient.get<TeachingLocalityProgress>(`${TEACHING}/courses/${id}/locality/${localityId}`);
  return { ...data, members: data?.members ?? [] };
}

/** `GET /videos/{id}/play` — lien signé de 15 min après contrôle du droit (D-FIN-09 / D-FIN-16, JP 06/11). */
export async function playTeachingVideo(id: string): Promise<TeachingVideoPlay> {
  const { data } = await apiClient.get<TeachingVideoPlay>(`${TEACHING}/videos/${id}/play`);
  return data;
}

/** Code d'une erreur de l'enseignement (`ApiError.error`), null sinon. */
export function teachingErrorCode(e: any): string | null {
  const code = e?.response?.data?.error;
  return typeof code === 'string' ? code : null;
}

/**
 * Lot FIN (JP 06/11) — SEUL point qui décide si le serveur a vraiment refusé un contenu ou une écriture de l'enseignement.
 * Un refus efface ce qui est gardé sur l'appareil et abandonne l'avancement en file ; tout le reste (réseau coupé, 5xx, 429,
 * 401, jeton refusé) n'efface rien, et se réessaie.
 *
 * <p>Un jeton refusé répond 403 SANS corps sur le vrai serveur, et non 401 : le `sendError(401)` de `JwtAuthenticationFilter`
 * repart par `/error`, qui n'est pas public (`RefusedTokenOverHttpTest`, backend). Seul un 403 qui porte un code machine
 * (`ApiError.error` : TEACHING_JOIN_REQUIRED, UNAUTHORIZED_ACCESS…) vient donc d'une décision sur le contenu.
 */
export function isTeachingRefusal(e: any): boolean {
  const status = e?.response?.status;
  if (status === 403) return /^[A-Z][A-Z0-9_]*$/.test(teachingErrorCode(e) ?? '');
  return status === 400 || status === 404 || status === 422;
}
