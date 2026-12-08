import { listOwnedResources, readOwned, removeOwned, writeOwned } from '@/services/offline/ownedStore';
import { touchCacheIndex } from '@/services/offline/lotKit';
import type { AssemblyGuest, MeetingDetail, MeetingSummary } from '@/services/assemblyApi';

/**
 * D-HL-16 / RG-HL-40 (JP 07/12, lot OFF-3, contrat 07_12_2026/04 §6.3) — RESSOURCES DE CACHE de la Vie d'assemblée
 * (rangées par compte dans l'`ownedStore`, purgées à la déconnexion) et ÉCHOS du serveur écrits après un envoi accepté.
 *
 * <p>Noms : `assembly.*` (préfixe réservé du lot, §3.3), en minuscules (règle de nom de l'`ownedStore`). ⚠ `assembly.local`
 * est le MAGASIN D'ÉCRITURE du lot (gardé à la déconnexion) : jamais une ressource de cache, jamais purgé ici.
 *
 * <p>Confidentialité (RG-JRN-13 / 14) : `assembly.meeting.{id}` peut contenir `prayerTopics` — seulement si le serveur
 * l'a rendu (`prayerTopicsVisible`), donnée du lecteur sur son propre téléphone, purgée à la déconnexion ; jamais dans
 * un résumé de file, un journal ni le texte copiable.
 */

export const LOCAL_RESOURCE = 'assembly.local';
export const RES_UNITS = 'assembly.units';
export const RES_MODULES = 'assembly.modules';
export const RES_MINE = 'assembly.mine';
export const RES_MY_PROGRESS = 'assembly.myprogress';
/** Index LRU des détails de réunion (max {@link MEETING_DETAILS_MAX}). */
export const RES_MEETINGS_INDEX = 'assembly.meetings-idx';
export const MEETING_DETAILS_MAX = 60;

const id = (v: string) => v.toLowerCase();
export const resRoster = (unitId: string) => `assembly.roster.${id(unitId)}`;
export const resGuests = (unitId: string) => `assembly.guests.${id(unitId)}`;
export const resGuestsAll = (unitId: string) => `assembly.guestsall.${id(unitId)}`;
export const resMeetings = (unitId: string, year: number) => `assembly.meetings.${id(unitId)}.${year}`;
export const resMeeting = (meetingId: string) => `assembly.meeting.${id(meetingId)}`;
export const resProgress = (unitId: string) => `assembly.progress.${id(unitId)}`;
export const resOverview = (moduleId: string | null) => `assembly.overview.${moduleId ? id(moduleId) : 'all'}`;

/** Fraîcheurs (§6.3). */
export const FRESH = {
  units: 10 * 60_000,
  modules: 6 * 3_600_000,
  roster: 3_600_000,
  guests: 10 * 60_000,
  meetings: 10 * 60_000,
  meeting: 10 * 60_000,
  progress: 30 * 60_000,
  overview: 30 * 60_000,
  mine: 30 * 60_000,
} as const;

/** Date de dernière modification d'un CR, telle que le serveur la compare (`updatedAt ?? createdAt`). */
export function meetingStamp(d: Pick<MeetingDetail, 'updatedAt' | 'createdAt'>): string | null {
  return d.updatedAt ?? d.createdAt ?? null;
}

/** Ligne de liste tirée d'un détail (même calcul que le serveur : total = comptes + sans l'application, D-JRN-05). */
export function summaryFromDetail(d: MeetingDetail, ownerId: string): MeetingSummary {
  return {
    id: d.id,
    unitId: d.unitId,
    unitName: d.unitName,
    meetingDate: d.meetingDate,
    breadBreaking: d.breadBreaking,
    attendeeCount: d.attendees.length + d.guests.length,
    moduleId: d.moduleId,
    moduleName: d.moduleName,
    bookTitle: d.bookTitle,
    chapters: [...d.chapters].sort((a, b) => a.orderIndex - b.orderIndex),
    attended: d.attendees.some((a) => a.userId === ownerId),
    withoutAppCount: d.guests.length,
    invitedCount: d.guests.filter((g) => g.kind === 'INVITE').length,
  };
}

/** Le détail lu ou reçu entre dans l'index LRU (les plus anciens au-delà de 60 sont oubliés). Ne lève jamais. */
export async function touchMeetingDetail(ownerId: string, meetingId: string): Promise<void> {
  await touchCacheIndex(ownerId, RES_MEETINGS_INDEX, resMeeting(meetingId), MEETING_DETAILS_MAX);
}

/** Listes de réunions (toutes années) d'une assemblée présentes en cache. */
async function meetingListResources(ownerId: string, unitId: string): Promise<string[]> {
  const prefix = `assembly.meetings.${id(unitId)}.`;
  return (await listOwnedResources(ownerId)).filter((r) => r.startsWith(prefix));
}

/**
 * Écho d'un CR accepté (§6.6, point 6) : détail écrit, ligne mise à jour dans la liste de son année (et retirée d'une
 * autre année si la date a changé). Une liste absente du cache n'est pas créée (elle n'aurait qu'une ligne). Ne lève
 * jamais : le cache n'est qu'une commodité, l'envoi est déjà accepté.
 */
export async function writeMeetingEcho(ownerId: string, detail: MeetingDetail): Promise<void> {
  try {
    await writeOwned(ownerId, resMeeting(detail.id), detail);
    await touchMeetingDetail(ownerId, detail.id);
    const year = Number(detail.meetingDate.slice(0, 4));
    const row = summaryFromDetail(detail, ownerId);
    for (const res of await meetingListResources(ownerId, detail.unitId)) {
      const env = await readOwned<MeetingSummary[]>(ownerId, res);
      if (!Array.isArray(env?.value)) continue;
      const others = env.value.filter((m) => m.id !== detail.id);
      const own = res === resMeetings(detail.unitId, year);
      if (!own && others.length === env.value.length) continue;
      const next = own
        ? [...others, row].sort((a, b) => b.meetingDate.localeCompare(a.meetingDate))
        : others;
      await writeOwned(ownerId, res, next);
    }
  } catch {
    // Cache seulement : la prochaine revalidation corrigera.
  }
}

/** Écho d'une suppression : détail retiré, ligne retirée de toutes les listes de l'assemblée. Ne lève jamais. */
export async function removeMeetingEcho(ownerId: string, unitId: string, meetingId: string): Promise<void> {
  try {
    await removeOwned(ownerId, resMeeting(meetingId));
    for (const res of await meetingListResources(ownerId, unitId)) {
      const env = await readOwned<MeetingSummary[]>(ownerId, res);
      if (!Array.isArray(env?.value) || !env.value.some((m) => m.id === meetingId)) continue;
      await writeOwned(
        ownerId,
        res,
        env.value.filter((m) => m.id !== meetingId),
      );
    }
  } catch {
    // idem
  }
}

/** Écho d'une personne sans l'application acceptée : ajoutée aux listes en cache de son assemblée. Ne lève jamais. */
export async function writeGuestEcho(ownerId: string, guest: AssemblyGuest): Promise<void> {
  try {
    for (const res of [resGuests(guest.unitId), resGuestsAll(guest.unitId)]) {
      const env = await readOwned<AssemblyGuest[]>(ownerId, res);
      if (!Array.isArray(env?.value)) continue;
      // Liste des ACTIVES : une fiche adoptée mais archivée n'y entre pas.
      if (res === resGuests(guest.unitId) && guest.archived) continue;
      await writeOwned(ownerId, res, [...env.value.filter((g) => g.id !== guest.id), guest]);
    }
  } catch {
    // idem
  }
}

/** RG-HL-46 : compte sans le module ou non concerné → toutes les ressources de cache `assembly.*` retirées. */
export async function removeAssemblyCaches(ownerId: string): Promise<void> {
  const names = await listOwnedResources(ownerId);
  await Promise.all(
    names.filter((r) => r.startsWith('assembly.') && r !== LOCAL_RESOURCE).map((r) => removeOwned(ownerId, r)),
  );
}
