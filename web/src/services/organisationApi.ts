import { apiClient } from './apiClient';
import type { Language, ModuleRole, PastoralTitle } from './authApi';
import type { PageResponse } from './donationApi';

/**
 * Organisation de l'église dans la ville — JP 29/12, contrat 29_12_2026/02 §6. Équipes, centres et quartiers
 * sont des étiquettes FACULTATIVES posées sur l'assemblée, pas des niveaux de l'arbre. Le serveur juge tous
 * les droits ; l'écran ne lit que `capabilities`, `actions`, `canManage` et `canAdminister`.
 *
 * PATCH : champ absent = inchangé, `null` = effacé.
 */
const BASE = '/api/church/org';

// Mirrors com.excellence.back.org.city.CityDtos
export interface Ref { id: string; name: string }
export interface PersonRef { id: string; fullName: string; pastoralTitle: PastoralTitle | null }

export interface OrgCity {
  id: string;
  name: string;
  hasTeams: boolean;
  hasCentres: boolean;
  hasQuartiers: boolean;
  capabilities: { manageCity: boolean; manageTeamIds: string[]; createAssembly: boolean; requestQuartier: boolean };
}

export interface OrgTeam {
  id: string;
  cityId: string;
  name: string;
  orderIndex: number;
  responsible: PersonRef | null;
  archived: boolean;
  assemblyCount: number;
  centreCount: number;
  canManage: boolean;
}

export interface OrgCentre {
  id: string;
  cityId: string;
  team: Ref;
  name: string;
  responsible: PersonRef | null;
  quartier: Ref | null;
  capacity: number | null;
  archived: boolean;
  assemblyCount: number;
  canManage: boolean;
}

export type QuartierStatus = 'ACTIVE' | 'REQUESTED' | 'REJECTED' | 'ARCHIVED';

export interface OrgQuartier {
  id: string;
  cityId: string;
  name: string;
  status: QuartierStatus;
  requestedBy: PersonRef | null;
  decisionComment: string | null;
  assemblyCount: number;
}

export type AssemblyStatus = 'ACTIVE' | 'INACTIVE' | 'FERMEE';
export type StatusReason = 'PLUS_DE_MEMBRES' | 'DIRIGEANT_PARTI' | 'DEMENAGEMENT' | 'FUSION' | 'AUTRE';
export type CoLeaderRole = 'FRACTION_DU_PAIN' | 'MESSAGE' | 'ASPECTS_PRATIQUES' | 'AUTRE';
export type LeaderKind = 'PRINCIPAL' | 'CO_LEADER';

export const STATUS_REASONS: StatusReason[] = ['PLUS_DE_MEMBRES', 'DIRIGEANT_PARTI', 'DEMENAGEMENT', 'FUSION', 'AUTRE'];
export const CO_LEADER_ROLES: CoLeaderRole[] = ['FRACTION_DU_PAIN', 'MESSAGE', 'ASPECTS_PRATIQUES', 'AUTRE'];
export const PASTORAL_TITLES: PastoralTitle[] = ['COORDINATEUR', 'CHEF_EQUIPE', 'CHEF_POLE', 'DIRIGEANT'];
export const CO_LEADER_MAX = 5;

export interface OrgLeader {
  id: string;
  userId: string;
  fullName: string;
  pastoralTitle: PastoralTitle | null;
  kind: LeaderKind;
  coRole: CoLeaderRole | null;
  coRoleLabel: string | null;
  startedOn: string | null;
  endedOn: string | null;
  active: boolean;
  otherAssemblyCount: number;
}

export interface OrgAssembly {
  id: string;
  name: string;
  cityId: string;
  cityName: string;
  language: Language;
  status: AssemblyStatus;
  statusEffectiveDate: string | null;
  openedOn: string | null;
  quartier: Ref | null;
  team: Ref | null;
  centre: Ref | null;
  principal: PersonRef | null;
  coLeaders: OrgLeader[];
  withoutLeader: boolean;
  pendingStopReport: boolean;
  /** Ce que l'appelant peut faire maintenant ; `changeStatus` est faux pour une FERMEE (`reopen` seul). */
  actions: {
    edit: boolean;
    changeTeam: boolean;
    manageLeaders: boolean;
    changeStatus: boolean;
    reopen: boolean;
    reportStop: boolean;
    viewMembers: boolean;
    /** Dirigeant de l'assemblée : peut nommer dirigeant un de ses membres (JP 29/12). */
    appointMembers: boolean;
  };
}

export interface OrgMember {
  id: string;
  fullName: string;
  username: string | null;
  phone: string | null;
  email: string | null;
  pastoralTitle: PastoralTitle | null;
  isLeader: boolean;
  active: boolean;
}

export interface MembersToFollow {
  assembly: { id: string; name: string; status: AssemblyStatus; statusEffectiveDate: string | null };
  members: OrgMember[];
}

export interface StatusHistoryEntry {
  id: string;
  oldStatus: AssemblyStatus | null;
  newStatus: AssemblyStatus;
  effectiveDate: string;
  reason: StatusReason | null;
  /** `null` sans droit sur le statut. */
  comment: string | null;
  source: string;
  prayer: boolean;
  authorName: string | null;
  createdAt: string;
}

export interface StopReport {
  id: string;
  assembly: Ref;
  reporterName: string | null;
  sinceDate: string;
  reason: StatusReason | null;
  comment: string | null;
  status: string;
  createdAt: string;
}

/** Mirrors com.excellence.back.org.city.DelegationDtos.Delegation */
export interface OrgDelegation {
  id: string;
  kind: 'CITY' | 'TEAM';
  city: Ref;
  team: Ref | null;
  user: { id: string; fullName: string; username: string | null };
  active: boolean;
  appointedByName: string | null;
  appointedAt: string;
  revokedAt: string | null;
}

// Mirrors com.excellence.back.org.city.CityAccountDtos
export interface OrgAccount {
  id: string;
  username: string | null;
  fullName: string;
  phoneNumber: string | null;
  countryCode: string | null;
  email: string | null;
  pastoralTitle: PastoralTitle | null;
  role: ModuleRole | null;
  active: boolean;
  mustChangePassword: boolean;
  supervisor: PersonRef | null;
  assembly: Ref | null;
  team: Ref | null;
  leads: { assembly: Ref; kind: LeaderKind }[];
  responsibleOf: { kind: 'TEAM' | 'CENTRE'; id: string; name: string }[];
  units: Ref[];
  cityCoordinator: boolean;
  canAdminister: boolean;
  createdAt: string | null;
}

/** Le serveur ne laisse conférer que ces rôles à un administrateur de ville ou d'équipe (D-ORG, contrat §5.4). */
export type GrantableRole = 'MEMBRE' | 'DIRIGEANT_UNITE' | 'DIRIGEANT';

export interface CreateAccountRequest {
  firstName: string;
  lastName: string;
  username?: string;
  phoneNumber?: string;
  countryCode?: string;
  email?: string;
  role: GrantableRole;
  pastoralTitle?: PastoralTitle;
  supervisorId?: string;
  assemblyId?: string;
  leadership?: LeaderKind;
  coRole?: CoLeaderRole;
  coRoleLabel?: string;
  unitIds?: string[];
  coordinatesCity?: boolean;
  teamId?: string;
}

export interface UpdateAccountRequest {
  fullName?: string;
  username?: string;
  phoneNumber?: string | null;
  countryCode?: string | null;
  email?: string | null;
  pastoralTitle?: PastoralTitle | null;
  supervisorId?: string | null;
  assemblyId?: string | null;
  role?: GrantableRole;
  unitIds?: string[];
  coordinatesCity?: boolean;
}

export interface AssemblyFilter {
  status?: AssemblyStatus[];
  teamId?: string;
  centreId?: string;
  quartierId?: string;
  withoutTeam?: boolean;
  withoutCentre?: boolean;
  withoutLeader?: boolean;
  title?: PastoralTitle;
  q?: string;
  page?: number;
  size?: number;
}

export interface AssemblyInput {
  name?: string;
  language?: Language;
  quartierId?: string | null;
  teamId?: string | null;
  centreId?: string | null;
  openedOn?: string | null;
  /** Création seulement. */
  principalUserId?: string;
}

const data = <T>(p: Promise<{ data: T }>): Promise<T> => p.then((r) => r.data);
const city = (id: string) => `${BASE}/cities/${id}`;
const assembly = (id: string) => `${BASE}/assemblies/${id}`;

// ---- villes, équipes, centres, quartiers
export const listOrgCities = (all = false) => data(apiClient.get<OrgCity[]>(`${BASE}/cities`, { params: all ? { all } : {} }));

export const listTeams = (cityId: string, includeArchived = false) =>
  data(apiClient.get<OrgTeam[]>(`${city(cityId)}/teams`, { params: { includeArchived } }));
export interface TeamInput { name?: string; orderIndex?: number; responsibleUserId?: string | null }
export const saveTeam = (cityId: string, id: string | null, body: TeamInput) =>
  data(id ? apiClient.patch<OrgTeam>(`${city(cityId)}/teams/${id}`, body) : apiClient.post<OrgTeam>(`${city(cityId)}/teams`, body));

export const listCentres = (cityId: string, includeArchived = false) =>
  data(apiClient.get<OrgCentre[]>(`${city(cityId)}/centres`, { params: { includeArchived } }));
export interface CentreInput {
  name?: string;
  teamId?: string;
  responsibleUserId?: string | null;
  quartierId?: string | null;
  capacity?: number | null;
}
export const saveCentre = (cityId: string, id: string | null, body: CentreInput) =>
  data(id ? apiClient.patch<OrgCentre>(`${city(cityId)}/centres/${id}`, body) : apiClient.post<OrgCentre>(`${city(cityId)}/centres`, body));

export const listQuartiers = (cityId: string, status: QuartierStatus = 'ACTIVE') =>
  data(apiClient.get<OrgQuartier[]>(`${city(cityId)}/quartiers`, { params: { status } }));
export const saveQuartier = (cityId: string, id: string | null, name: string) =>
  data(
    id
      ? apiClient.patch<OrgQuartier>(`${city(cityId)}/quartiers/${id}`, { name })
      : apiClient.post<OrgQuartier>(`${city(cityId)}/quartiers`, { name }),
  );
export const requestQuartier = (cityId: string, name: string) =>
  data(apiClient.post<OrgQuartier>(`${city(cityId)}/quartiers/requests`, { name }));
export const decideQuartier = (cityId: string, id: string, body: { approve: boolean; name?: string; comment?: string }) =>
  data(apiClient.post<OrgQuartier>(`${city(cityId)}/quartiers/${id}/decision`, body));

export type LabelKind = 'teams' | 'centres' | 'quartiers';
export const setLabelArchived = (cityId: string, kind: LabelKind, id: string, archived: boolean) =>
  data(apiClient.post<unknown>(`${city(cityId)}/${kind}/${id}/${archived ? 'archive' : 'restore'}`));

// ---- administrateurs d'équipe
export const listTeamAdmins = (cityId: string) => data(apiClient.get<OrgDelegation[]>(`${city(cityId)}/team-admins`));
export const grantTeamAdmin = (cityId: string, teamId: string, userId: string) =>
  data(apiClient.post<OrgDelegation>(`${city(cityId)}/team-admins`, { teamId, userId }));
export const revokeTeamAdmin = (cityId: string, id: string) =>
  data(apiClient.delete<void>(`${city(cityId)}/team-admins/${id}`));

// ---- assemblées
export const listCityAssemblies = (cityId: string, filter: AssemblyFilter) =>
  data(
    apiClient.get<PageResponse<OrgAssembly>>(`${city(cityId)}/assemblies`, {
      // Spring lit une liste séparée par des virgules (axios écrirait `status[]=`).
      params: { ...filter, status: filter.status?.join(',') },
    }),
  );

/** Toutes les assemblées du filtre : la vue groupée a besoin de la ville entière, pas d'une page. */
export async function listAllCityAssemblies(cityId: string, filter: AssemblyFilter): Promise<OrgAssembly[]> {
  const all: OrgAssembly[] = [];
  for (let page = 0; ; page += 1) {
    const res = await listCityAssemblies(cityId, { ...filter, page, size: 200 });
    all.push(...res.content);
    if (page + 1 >= res.totalPages) return all;
  }
}

export const getAssembly = (id: string) => data(apiClient.get<OrgAssembly>(assembly(id)));
export const createAssembly = (cityId: string, body: AssemblyInput) =>
  data(apiClient.post<OrgAssembly>(`${city(cityId)}/assemblies`, body));
export const updateAssembly = (id: string, body: AssemblyInput) => data(apiClient.patch<OrgAssembly>(assembly(id), body));
export const listAssemblyMembers = (id: string) => data(apiClient.get<OrgMember[]>(`${assembly(id)}/members`));
export const listMembersToFollow = (cityId: string) =>
  data(apiClient.get<MembersToFollow[]>(`${BASE}/members-to-follow`, { params: { cityId } }));

// ---- dirigeants
export const listAssemblyLeaders = (id: string, history: boolean) =>
  data(apiClient.get<OrgLeader[]>(`${assembly(id)}/leaders`, { params: { history } }));
export const setPrincipal = (id: string, body: { userId: string | null; startedOn?: string; previousBecomesCoLeader?: boolean }) =>
  data(apiClient.put<OrgAssembly>(`${assembly(id)}/principal`, body));
export const addCoLeader = (id: string, body: { userId: string; coRole?: CoLeaderRole; coRoleLabel?: string; startedOn?: string }) =>
  data(apiClient.post<OrgAssembly>(`${assembly(id)}/co-leaders`, body));
export const updateCoLeader = (id: string, leaderId: string, body: { coRole: CoLeaderRole; coRoleLabel?: string }) =>
  data(apiClient.patch<OrgAssembly>(`${assembly(id)}/co-leaders/${leaderId}`, body));
export const removeCoLeader = (id: string, leaderId: string) =>
  data(apiClient.delete<OrgAssembly>(`${assembly(id)}/co-leaders/${leaderId}`));

// ---- statut
export const changeAssemblyStatus = (
  id: string,
  body: { status: AssemblyStatus; effectiveDate: string; reason?: StatusReason; comment?: string; prayer?: boolean },
) => data(apiClient.post<{ assembly: OrgAssembly; meetingsAfterEffectiveDate: number }>(`${assembly(id)}/status`, body));
export const listStatusHistory = (id: string) => data(apiClient.get<StatusHistoryEntry[]>(`${assembly(id)}/status-history`));
export const reportStop = (id: string, body: { sinceDate: string; reason?: StatusReason; comment?: string }) =>
  data(apiClient.post<StopReport>(`${assembly(id)}/stop-reports`, body));
export const listStopReports = (cityId: string) => data(apiClient.get<StopReport[]>(`${city(cityId)}/stop-reports`));
export const dismissStopReport = (id: string) => data(apiClient.post<void>(`${BASE}/stop-reports/${id}/dismiss`));

// ---- comptes
export interface AccountFilter {
  q?: string;
  teamId?: string;
  assemblyId?: string;
  title?: PastoralTitle;
  role?: ModuleRole;
  unattached?: boolean;
  active?: boolean;
  page?: number;
  size?: number;
}
export const listAccounts = (cityId: string, filter: AccountFilter) =>
  data(apiClient.get<PageResponse<OrgAccount>>(`${city(cityId)}/accounts`, { params: filter }));
export const suggestUsername = (cityId: string, firstName: string, lastName: string) =>
  data(apiClient.get<{ username: string }>(`${city(cityId)}/accounts/username-suggestion`, { params: { firstName, lastName } }));
export const listSupervisorCandidates = (cityId: string, q: string, teamId?: string) =>
  data(apiClient.get<PersonRef[]>(`${city(cityId)}/accounts/supervisor-candidates`, { params: { q: q || undefined, teamId } }));
/** `provisionalPassword` n'est renvoyé qu'ici et à la réinitialisation : ne jamais le mettre en cache. */
export const createAccount = (cityId: string, body: CreateAccountRequest) =>
  data(apiClient.post<{ account: OrgAccount; provisionalPassword: string }>(`${city(cityId)}/accounts`, body));
export const updateAccount = (cityId: string, id: string, body: UpdateAccountRequest) =>
  data(apiClient.patch<OrgAccount>(`${city(cityId)}/accounts/${id}`, body));
export const resetAccountPassword = (cityId: string, id: string) =>
  data(apiClient.post<{ provisionalPassword: string }>(`${city(cityId)}/accounts/${id}/reset-password`, {}));
export const setAccountActive = (cityId: string, id: string, active: boolean) =>
  data(apiClient.post<OrgAccount>(`${city(cityId)}/accounts/${id}/${active ? 'reactivate' : 'deactivate'}`));
