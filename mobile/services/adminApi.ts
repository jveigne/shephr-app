import type { AxiosRequestConfig } from 'axios';
import { apiClient } from '@/services/apiClient';
import type { Language, ModuleRole } from '@/services/authApi';

// Structure org scopée (Lot 3.4 mobile) — calque l'adminApi web. Endpoints `/api/church/admin/*`
// ouverts/scopés au Lot 3.2 : la VISIBILITÉ et l'ÉCRITURE sont enforcées côté backend (403 hors périmètre).

// ---------------- Countries (lecture seule, scopée — picker) ----------------
export interface CountryResponse {
  id: string;
  name: string;
  nameEn: string;
  code: string;
  active: boolean;
}

export async function listCountries(config?: AxiosRequestConfig): Promise<CountryResponse[]> {
  // D-HL-37 (JP 08/12) : `config` facultatif (délai / jeton épinglé des lectures de pilotage hors ligne).
  const { data } = await apiClient.get<CountryResponse[]>('/api/church/admin/countries', config);
  return data;
}

// RDG 25/07 : création/suppression d'une NATION ouvertes au SECRETARIAT du ministère (garde
// serveur `requireSuperAdminOrSecretariat`). La modification reste back-office SUPER_ADMIN.
export type ContinentCode =
  | 'EUROPE' | 'AFRIQUE' | 'ASIE' | 'AMERIQUE_NORD' | 'AMERIQUE_SUD' | 'OCEANIE';

export interface ContinentResponse {
  id: string;
  code: ContinentCode;
  name: string;
  nameEn: string;
}

export async function listContinents(): Promise<ContinentResponse[]> {
  const { data } = await apiClient.get<ContinentResponse[]>('/api/church/admin/continents');
  return data;
}

export async function createCountry(payload: {
  ministryId: string;
  continentId: string;
  /** ISO 3166-1 alpha-2 (2 lettres majuscules). */
  code: string;
  name: string;
  nameEn: string;
  /** ISO 4217 (3 lettres majuscules). */
  defaultCurrency: string;
}) {
  const { data } = await apiClient.post<CountryResponse>('/api/church/admin/countries', payload);
  return data;
}

export async function deleteCountry(id: string): Promise<void> {
  await apiClient.delete(`/api/church/admin/countries/${id}`);
}

// ---------------- Zones ----------------
export interface ZoneResponse {
  id: string;
  countryId: string;
  countryName: string;
  countryCode: string;
  name: string;
  description: string | null;
  active: boolean;
}

export async function listZones(countryId?: string, config?: AxiosRequestConfig): Promise<ZoneResponse[]> {
  const { data } = await apiClient.get<ZoneResponse[]>('/api/church/admin/zones', {
    ...config,
    params: countryId ? { countryId } : undefined,
  });
  return data;
}

export async function createZone(payload: { countryId: string; name: string; description?: string }) {
  const { data } = await apiClient.post<ZoneResponse>('/api/church/admin/zones', payload);
  return data;
}

export async function updateZone(id: string, payload: { name?: string; description?: string; active?: boolean }) {
  const { data } = await apiClient.patch<ZoneResponse>(`/api/church/admin/zones/${id}`, payload);
  return data;
}

export async function deleteZone(id: string): Promise<void> {
  await apiClient.delete(`/api/church/admin/zones/${id}`);
}

// ---------------- Localities ----------------
export interface LocalityResponse {
  id: string;
  ministryId: string;
  zoneId: string | null;
  zoneName: string | null;
  name: string;
  country: string | null;
}

export async function listLocalities(
  params: { zoneId?: string } = {},
  config?: AxiosRequestConfig,
): Promise<LocalityResponse[]> {
  const { data } = await apiClient.get<LocalityResponse[]>('/api/church/admin/localities', { ...config, params });
  return data;
}

export async function createLocality(payload: { ministryId: string; zoneId?: string; name: string; country?: string }) {
  const { data } = await apiClient.post<LocalityResponse>('/api/church/admin/localities', payload);
  return data;
}

export async function updateLocality(id: string, payload: { name?: string; zoneId?: string; country?: string }) {
  const { data } = await apiClient.patch<LocalityResponse>(`/api/church/admin/localities/${id}`, payload);
  return data;
}

export async function deleteLocality(id: string): Promise<void> {
  await apiClient.delete(`/api/church/admin/localities/${id}`);
}

// ---------------- Units ----------------
export type UnitType = 'CENTER' | 'ASSEMBLY';

export interface UnitResponse {
  id: string;
  ministryId: string;
  localityId: string;
  localityName: string;
  name: string;
  type: UnitType;
  joinCode: string;
  active: boolean;
  /** D-ETU-24 (JP 21/10) : langue de l'assemblée (défaut FR). */
  language: Language;
}

export async function listUnits(params: { localityId?: string } = {}, config?: AxiosRequestConfig): Promise<UnitResponse[]> {
  const { data } = await apiClient.get<UnitResponse[]>('/api/church/admin/units', { ...config, params });
  return data;
}

/**
 * RG-BQ-12 (JP 16/08) — la création d'une ASSEMBLÉE n'a plus aucune contrainte géographique :
 * tout compte du ministère en crée une dans la ville de son choix (la VILLE, elle, reste créée
 * par le secrétariat).
 *
 * <p>`leaderUserId` (compte EXISTANT) est FACULTATIF : omis, le CRÉATEUR devient responsable et
 * passe `DIRIGEANT_UNITE` s'il était `MEMBRE` — jamais de rétrogradation, et son rôle Dons n'est
 * pas promu. Son assemblée « maison » (`goalUnitId`) ne bouge pas. Le code 422
 * `UNIT_LEADER_REQUIRED` ne peut donc plus être levé pour un non-superAdmin.
 *
 * <p>L'affectation est faite par le backend dans la MÊME transaction que la création — inutile
 * (et risqué) d'enchaîner deux appels ici. Erreur métier : 422 `STRUCTURE_NAME_EXISTS` (deux
 * assemblées du même nom dans une même ville).
 */
export async function createUnit(payload: {
  ministryId: string; localityId: string; name: string; type: UnitType; leaderUserId?: string;
  /** D-ETU-24 (JP 21/10) : facultatif, défaut FR côté serveur. */
  language?: Language;
}) {
  const { data } = await apiClient.post<UnitResponse>('/api/church/admin/units', payload);
  return data;
}

/** D-ETU-24 (JP 21/10) : `language` absent = inchangé. */
export async function updateUnit(id: string, payload: {
  name?: string; localityId?: string; type?: UnitType; active?: boolean; language?: Language;
}) {
  const { data } = await apiClient.patch<UnitResponse>(`/api/church/admin/units/${id}`, payload);
  return data;
}

export async function deleteUnit(id: string): Promise<void> {
  await apiClient.delete(`/api/church/admin/units/${id}`);
}

// ---------------- Invitations (UC-DIR-04) ----------------
// POST /api/church/admin/users/invite — route `authenticated()`, le périmètre (rôle ≤ le sien,
// sous-arbre) est enforcé côté backend. V1 : aucun email envoyé, on récupère le code court à
// transmettre à l'invité (flux d'activation par code — cf. (auth)/activate).

export interface InviteUserRequest {
  /** A1 (RG-ID-02) — email de contact facultatif ; identifiant OU email requis. */
  email?: string;
  /** A1 (RG-ID-01) — identifiant de connexion attribué (type pveigne@shephr.org). */
  username?: string;
  fullName: string;
  donationRole?: ModuleRole;
  donationUnitId?: string;
  /** 21/07 — invitation de DIRIGEANTS (module Goals) : plus jamais de MEMBRE depuis le mobile. */
  goalRole?: ModuleRole;
  goalUnitId?: string;
}

export interface InviteUserResponse {
  userId: string;
  email: string | null;
  invitationToken: string;
  invitationShortCode: string;
}

export async function inviteUser(payload: InviteUserRequest): Promise<InviteUserResponse> {
  const { data } = await apiClient.post<InviteUserResponse>(
    '/api/church/admin/users/invite',
    payload,
  );
  return data;
}

// ---------------- Membres (Lot S1 — 21/07) ----------------
// GET /api/church/admin/users — route `authenticated()`, liste SCOPÉE côté backend (sous-arbre
// superviseur + unités visibles ; LEADER/SECRETARIAT = ministère ; MEMBRE = lui-même).

export interface AdminUserResponse {
  id: string;
  email: string | null;
  /** A1 — identifiant de connexion (null pour les comptes historiques). */
  username: string | null;
  fullName: string;
  superAdmin: boolean;
  supervisorId: string | null;
  donationRole: ModuleRole | null;
  donationUnitId: string | null;
  goalRole: ModuleRole | null;
  goalUnitId: string | null;
  active: boolean;
  /**
   * A soumis SES engagements pour l'année courante.
   *
   * <p>RG-BQ-06 (16/08) — la sémantique a changé : `true` soumis · `false` pas encore ·
   * `null` **uniquement** compte sans `goalUnitId` ou `superAdmin`. Un DIRIGEANT de ville, un
   * SENIOR, un COORDINATEUR ou un SECRETARIAT rattachés valent désormais `true`/`false` comme
   * les autres — ⚠ ne plus afficher de libellé « non applicable » attaché à un rôle.
   * Mirrors com.excellence.back.auth.admin.user.dto.AdminUserResponse#goalSubmitted
   */
  goalSubmitted: boolean | null;
}

export interface UsersPage {
  content: AdminUserResponse[];
  totalElements: number;
  /** Enveloppe Page de Spring : vrai sur la dernière page (pagination serveur, JP 31/07). */
  last?: boolean;
}

/**
 * Compteur « X / Y ont soumis leur engagement » (JP 14/08) — calculé par le SERVEUR sur TOUT le
 * périmètre filtré, pas sur les lignes chargées (la liste est paginée et s'empile).
 * Mirrors com.excellence.back.auth.admin.user.dto.GoalSubmissionSummaryResponse
 */
export interface GoalSubmissionSummary {
  submitted: number;
  total: number;
}

export async function fetchGoalSubmissionSummary(
  params: { placeNodeId?: string; search?: string } = {},
  config?: AxiosRequestConfig,
): Promise<GoalSubmissionSummary> {
  const { data } = await apiClient.get<GoalSubmissionSummary>(
    '/api/church/admin/users/goal-submission-summary',
    { ...config, params },
  );
  return data;
}

export async function listUsers(
  // JP 31/07 — filtrage et pagination CÔTÉ SERVEUR : `placeNodeId` (nation, région ou ville)
  // et `search` (noms approchés, indépendant du filtre géographique) sont résolus par le backend.
  params: { active?: boolean; page?: number; size?: number; placeNodeId?: string; search?: string } = {},
  config?: AxiosRequestConfig,
): Promise<UsersPage> {
  const { data } = await apiClient.get<UsersPage>('/api/church/admin/users', { ...config, params });
  return data;
}

// ---------------- Historique des créations d'assemblées (palier C4 — JP 14/08) ----------------
// GET /api/church/admin/units/history — LECTURE SEULE, trié par les plus récentes (tri porté par
// le backend). Garde serveur : SUPER_ADMIN (tous ministères) ou SECRETARIAT (le sien seul) ; tout
// autre rôle reçoit un 403. Le gating d'écran évite d'afficher une entrée inutile, il ne remplace
// pas cette garde.

/** Mirrors com.excellence.back.org.admin.unit.dto.AssemblyCreationResponse */
export interface AssemblyCreationRow {
  unitId: string;
  name: string;
  cityName: string | null;
  regionName: string | null;
  nationName: string | null;
  /** Instant ISO. */
  createdAt: string;
  createdById: string | null;
  /** `null` pour les assemblées créées AVANT la migration org/18 → afficher « — ». */
  createdByName: string | null;
  createdByRole: ModuleRole | null;
}

export interface AssemblyHistoryPage {
  content: AssemblyCreationRow[];
  totalElements: number;
  /** Enveloppe Page de Spring : vrai sur la dernière page. */
  last?: boolean;
}

export async function listAssemblyHistory(
  params: { ministryId?: string; page?: number; size?: number } = {},
): Promise<AssemblyHistoryPage> {
  const { data } = await apiClient.get<AssemblyHistoryPage>(
    '/api/church/admin/units/history',
    { params },
  );
  return data;
}
