import type {
  AssemblyGuest,
  AssemblyGuestKind,
  MeetingDetail,
  MeetingSummary,
  TeachingChapter,
  TeachingModule,
} from '@/services/assemblyApi';
import { localRef } from '@/services/offline/lotKit';
import type { SendFailure } from '@/services/offline/outbox';
import { isPending, type AssemblyLocal, type LocalGuest, type LocalMeeting } from '@/services/offline/assemblyLocal';

/**
 * RG-HL-40 (JP 07/12, lot OFF-3, contrat 07_12_2026/04 §6.5) — LECTURE des écrans de la Vie d'assemblée : réunions du
 * serveur (cache) PLUS objets locaux pas encore acceptés, sans appel réseau. Rien n'est recalculé de ce qui relève du
 * serveur : `canWrite` et `prayerTopicsVisible` restent la dernière valeur reçue (création locale : l'auteur écrit et
 * lit ses propres sujets) ; l'avancement affiché reste celui du serveur (`offline.assembly.progressStale`).
 */

export const EMPTY_LOCAL: AssemblyLocal = { guests: {}, meetings: {} };

/** État affiché d'un objet local en attente : en file (`pending`) ou refusé (`rejected`). */
export type LocalStatus = { kind: 'pending' } | { kind: 'rejected'; failure: SendFailure };

export function localStatus(o: LocalMeeting | LocalGuest): LocalStatus | null {
  if (o.rejected) return { kind: 'rejected', failure: o.rejected };
  return isPending(o) ? { kind: 'pending' } : null;
}

/** Chapitres d'un état local, dans l'ordre du module (catalogue en cache, sinon ceux du détail de base). */
function chaptersOf(
  chapterIds: string[],
  moduleId: string | null,
  modules: TeachingModule[] | null,
  base: MeetingDetail | null,
): { chapters: TeachingChapter[]; moduleName: string | null; bookTitle: string | null } {
  const mod = modules?.find((m) => m.id === moduleId) ?? null;
  const pool = [...(mod?.chapters ?? []), ...(base?.chapters ?? [])];
  const byId = new Map(pool.map((c) => [c.id, c]));
  const chapters = chapterIds
    .map((id) => byId.get(id))
    .filter((c): c is TeachingChapter => !!c)
    .sort((a, b) => a.orderIndex - b.orderIndex);
  const sameModule = base && base.moduleId === moduleId;
  return {
    chapters,
    moduleName: mod?.name ?? (sameModule ? base.moduleName : null),
    bookTitle: mod?.bookTitle ?? (sameModule ? base.bookTitle : null),
  };
}

/** Nom et type d'une personne cochée (référence = id du serveur ou `l-{clientId}`). */
function guestLabel(
  ref: string,
  m: LocalMeeting,
  local: AssemblyLocal,
  base: MeetingDetail | null,
): { name: string; kind: AssemblyGuestKind } {
  const known = m.guestLabels[ref];
  if (known) return known;
  const fromBase = base?.guests.find((g) => g.guestId === ref);
  if (fromBase) return { name: fromBase.displayName, kind: fromBase.kind };
  const lg = Object.values(local.guests).find((g) => g.serverId === ref || localRef(g.clientId) === ref);
  return lg ? { name: lg.displayName, kind: lg.kind } : { name: '—', kind: 'INVITE' };
}

/** Détail AFFICHÉ d'un CR local (création, ou modification par-dessus le détail du serveur `base`). */
export function localDetail(
  m: LocalMeeting,
  local: AssemblyLocal,
  modules: TeachingModule[] | null,
  base: MeetingDetail | null,
): MeetingDetail {
  const s = m.state;
  const reading = chaptersOf(s.chapterIds, s.moduleId, modules, base);
  return {
    id: m.serverId ?? localRef(m.clientId),
    unitId: m.unitId,
    unitName: m.unitName || base?.unitName || null,
    meetingDate: s.meetingDate,
    breadBreaking: s.breadBreaking,
    attendees: s.attendeeIds.map((userId) => ({
      userId,
      displayName:
        m.attendeeNames[userId] ?? base?.attendees.find((a) => a.userId === userId)?.displayName ?? '—',
    })),
    moduleId: s.chapterIds.length > 0 ? s.moduleId : null,
    moduleName: s.chapterIds.length > 0 ? reading.moduleName : null,
    bookTitle: s.chapterIds.length > 0 ? reading.bookTitle : null,
    chapters: reading.chapters,
    // Droit du serveur, dernière valeur reçue ; une création locale est l'œuvre d'un dirigeant qui écrit.
    canWrite: base?.canWrite ?? true,
    createdById: base?.createdById ?? null,
    createdAt: base?.createdAt ?? null,
    updatedById: base?.updatedById ?? null,
    updatedAt: base?.updatedAt ?? null,
    guests: s.guestRefs.map((ref) => {
      const l = guestLabel(ref, m, local, base);
      return { guestId: ref, displayName: l.name, kind: l.kind };
    }),
    notes: s.notes ? s.notes : null,
    // RG-JRN-13 / 14 : sujets non visibles → jamais affichés (ceux du serveur restent inchangés, non envoyés).
    prayerTopics: m.prayerTopicsVisible ? (s.prayerTopics ?? base?.prayerTopics ?? null) || null : null,
    prayerTopicsVisible: m.prayerTopicsVisible,
  };
}

/** Ligne de liste d'un CR local (même calcul que le serveur : total = comptes + sans l'application). */
export function localSummary(
  m: LocalMeeting,
  local: AssemblyLocal,
  modules: TeachingModule[] | null,
  base: MeetingSummary | null,
  ownerId: string | null,
): MeetingSummary {
  const s = m.state;
  const reading = chaptersOf(s.chapterIds, s.moduleId, modules, null);
  const kinds = s.guestRefs.map((ref) => guestLabel(ref, m, local, null).kind);
  const withChapters = s.chapterIds.length > 0;
  return {
    id: m.serverId ?? localRef(m.clientId),
    unitId: m.unitId,
    unitName: m.unitName || base?.unitName || null,
    meetingDate: s.meetingDate,
    breadBreaking: s.breadBreaking,
    attendeeCount: s.attendeeIds.length + s.guestRefs.length,
    moduleId: withChapters ? s.moduleId : null,
    moduleName: withChapters ? (reading.moduleName ?? base?.moduleName ?? null) : null,
    bookTitle: withChapters ? (reading.bookTitle ?? base?.bookTitle ?? null) : null,
    chapters: reading.chapters.length > 0 || !base ? reading.chapters : base.chapters,
    attended: !!ownerId && s.attendeeIds.includes(ownerId),
    withoutAppCount: s.guestRefs.length,
    invitedCount: kinds.filter((k) => k === 'INVITE').length,
  };
}

export interface MeetingRow {
  summary: MeetingSummary;
  status: LocalStatus | null;
}

/**
 * §6.5 — journal d'une assemblée pour une année : réunions du serveur, chacune remplacée par son objet local s'il en a
 * un (suppression en attente : masquée ; refusée : affichée avec sa raison), plus les CR créés sur le téléphone et pas
 * encore acceptés. Plus récentes d'abord.
 */
export function mergeMeetings(
  server: MeetingSummary[] | null,
  local: AssemblyLocal,
  unitId: string,
  year: number,
  modules: TeachingModule[] | null,
  ownerId: string | null,
): MeetingRow[] {
  const mine = Object.values(local.meetings).filter((m) => m.unitId === unitId);
  const byServer = new Map(mine.filter((m) => m.serverId).map((m) => [m.serverId!, m]));
  const rows: MeetingRow[] = [];
  const seen = new Set<string>();
  for (const s of server ?? []) {
    seen.add(s.id);
    const m = byServer.get(s.id);
    if (!m) {
      rows.push({ summary: s, status: null });
      continue;
    }
    const status = localStatus(m);
    if (m.deleted && status?.kind !== 'rejected') continue;
    if (!status) {
      rows.push({ summary: s, status: null });
      continue;
    }
    const sum = localSummary(m, local, modules, s, ownerId);
    if (Number(sum.meetingDate.slice(0, 4)) === year) rows.push({ summary: sum, status });
  }
  for (const m of mine) {
    if (m.serverId && seen.has(m.serverId)) continue;
    const status = localStatus(m);
    if (!status || (m.deleted && status.kind !== 'rejected')) continue;
    if (Number(m.state.meetingDate.slice(0, 4)) !== year) continue;
    rows.push({ summary: localSummary(m, local, modules, null, ownerId), status });
  }
  return rows.sort((a, b) => b.summary.meetingDate.localeCompare(a.summary.meetingDate));
}

/** Des CR de l'assemblée attendent encore le serveur (l'avancement affiché ne les compte pas). */
export function hasPendingMeetings(local: AssemblyLocal, unitId: string | null): boolean {
  return !!unitId && Object.values(local.meetings).some((m) => m.unitId === unitId && !!localStatus(m));
}

/** Personne proposée dans un CR : fiche du serveur, ou personne locale (`l-{clientId}` tant qu'elle n'est pas acceptée). */
export interface GuestChoice {
  guestId: string;
  name: string;
  kind: AssemblyGuestKind;
  pending: boolean;
}

/**
 * D-HL-22 — personnes ACTIVES d'une assemblée : cache du serveur + personnes locales (acceptées mais pas encore dans
 * le cache : sous leur id du serveur ; en attente : sous `l-{clientId}`, marquées « (en attente) »). Les refusées
 * n'y sont pas (elles restent sur l'écran de gestion, « Non envoyé »).
 */
export function guestChoices(server: AssemblyGuest[] | null, local: AssemblyLocal, unitId: string): GuestChoice[] {
  const byId = new Map<string, GuestChoice>();
  for (const g of server ?? []) {
    if (!g.archived) byId.set(g.id, { guestId: g.id, name: g.displayName, kind: g.kind, pending: false });
  }
  for (const lg of Object.values(local.guests)) {
    if (lg.unitId !== unitId || lg.rejected) continue;
    if (lg.serverId) {
      if (!byId.has(lg.serverId)) {
        byId.set(lg.serverId, { guestId: lg.serverId, name: lg.displayName, kind: lg.kind, pending: false });
      }
    } else {
      const ref = localRef(lg.clientId);
      byId.set(ref, { guestId: ref, name: lg.displayName, kind: lg.kind, pending: true });
    }
  }
  return [...byId.values()];
}

/** Personnes locales d'une assemblée encore à envoyer ou refusées (écran de gestion). */
export function unsentGuests(local: AssemblyLocal, unitId: string): LocalGuest[] {
  return Object.values(local.guests)
    .filter((g) => g.unitId === unitId && !!localStatus(g) && !g.serverId)
    .sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }));
}
