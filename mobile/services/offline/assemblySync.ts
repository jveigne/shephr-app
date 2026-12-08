import {
  createAssemblyGuest,
  createMeetingIdempotent,
  deleteMeeting,
  listAssemblyGuests,
  updateMeeting,
  type MeetingDetail,
  type MeetingRequest,
} from '@/services/assemblyApi';
import { newEventClientId } from '@/services/eventQueue';
import {
  toSendFailure,
  type OutboxHandler,
  type OutboxItem,
  type OutboxKind,
  type OutboxOutcome,
  type RejectedItem,
  type SendFailure,
} from '@/services/offline/outbox';
import {
  classifyItemError,
  DEPENDENCY_REJECTED,
  isLocalRef,
  pinned,
  refClientId,
  WAITING_DEPENDENCY,
} from '@/services/offline/lotKit';
import { meetingStamp, removeMeetingEcho, writeGuestEcho, writeMeetingEcho } from '@/services/offline/assemblyCache';
import {
  assemblyLocalStore,
  findLocalGuest,
  findLocalMeeting,
  guestAccepted,
  markLocalRejected,
  markPostAttempted,
  meetingAccepted,
  meetingGone,
  meetingSummary,
  normalizeGuestName,
  setDroppedGuests,
  setMeetingOp,
  setMeetingServer,
  type LocalMeeting,
} from '@/services/offline/assemblyLocal';

/**
 * D-HL-21 / D-HL-22 (JP 07/12, lot OFF-3, contrat 07_12_2026/04 §6.6) — GESTIONNAIRE DE FILE de la Vie d'assemblée :
 * `assembly.guest` (rang 200) puis `assembly.meeting` (rang 210), un élément par envoi (`maxBatch: 1`), jeton ÉPINGLÉ
 * (RG-HL-45). Le corps est construit à l'envoi depuis `assembly.local` (RG-HL-43). Les personnes partent AVANT les CR :
 * un CR qui coche une personne encore locale l'attend (`OFFLINE_WAITING_DEPENDENCY`), puis part avec son id du serveur.
 *
 * <p>Codes qui valent SUCCÈS, traités avant le classement standard D-HL-17 (`classifyItemError`) :
 * `GUEST_ALREADY_EXISTS` → adoption de la fiche active de même nom ; `DELETE` → 404 ; création supprimée en file →
 * `MEETING_DELETED`.
 */

const ORDER: Partial<Record<OutboxKind, number>> = { 'assembly.guest': 200, 'assembly.meeting': 210 };

const done = (clientId: string, partial?: RejectedItem[]): OutboxOutcome => ({
  clientId,
  outcome: 'done',
  ...(partial && partial.length > 0 ? { partial } : {}),
});

function codeOf(e: unknown): string | null {
  return toSendFailure(e).code;
}

function statusOf(e: unknown): number | null {
  return toSendFailure(e).status;
}

/**
 * D-HL-17 — échec d'un élément : `throw` relance l'erreur d'origine (le socle arrête le vidage, rien n'est perdu) ;
 * `reject` pose le refus sur l'objet local (« Non envoyé ») ; `retry` = nouvel essai espacé.
 */
async function fail(kind: 'guest' | 'meeting', clientId: string, e: unknown): Promise<OutboxOutcome> {
  const c = classifyItemError(e);
  if (c.action === 'throw') throw e;
  if (c.action === 'reject') await markLocalRejected(kind, clientId, c.failure);
  return { clientId, outcome: c.action, failure: c.failure };
}

// ─── assembly.guest ───────────────────────────────────────────────────────────────────────────

async function sendGuest(item: OutboxItem, token: string): Promise<OutboxOutcome> {
  const g = findLocalGuest(item.clientId);
  // Objet retiré entre-temps, ou déjà accepté dans cet état : rien à envoyer.
  if (!g || (g.serverId && g.acceptedChangedAt === g.changedAt)) return done(item.clientId);
  const sent = g.changedAt;
  try {
    const created = await createAssemblyGuest(
      g.unitId,
      { displayName: g.displayName, kind: g.kind, clientId: g.clientId },
      pinned(token),
    );
    await guestAccepted(g.clientId, created.id, sent);
    await writeGuestEcho(item.ownerId, created);
    return done(item.clientId);
  } catch (e) {
    if (statusOf(e) === 422 && codeOf(e) === 'GUEST_ALREADY_EXISTS') {
      // D-HL-22 / A3 : même nom créé ailleurs entre-temps → la fiche ACTIVE de même nom normalisé est adoptée.
      try {
        const list = await listAssemblyGuests(g.unitId, false, pinned(token));
        const norm = normalizeGuestName(g.displayName);
        const match = list.find((x) => !x.archived && normalizeGuestName(x.displayName) === norm);
        if (match) {
          await guestAccepted(g.clientId, match.id, sent);
          await writeGuestEcho(item.ownerId, match);
          return done(item.clientId);
        }
      } catch (e2) {
        return fail('guest', item.clientId, e2);
      }
    }
    return fail('guest', item.clientId, e);
  }
}

// ─── assembly.meeting ─────────────────────────────────────────────────────────────────────────

type Resolved =
  | { wait: true; failure: SendFailure }
  | { wait: false; guestIds: string[]; dropped: { name: string; code: string }[] };

/** §6.6 point 1 — personnes : id du serveur, attente d'une personne locale en file, ou retrait (refusée / introuvable). */
function resolveGuests(m: LocalMeeting, allowWait: boolean): Resolved {
  const ids = new Set<string>();
  const dropped: { name: string; code: string }[] = [];
  for (const ref of m.state.guestRefs) {
    if (!isLocalRef(ref)) {
      ids.add(ref);
      continue;
    }
    const g = findLocalGuest(refClientId(ref) ?? '');
    if (g?.serverId) {
      ids.add(g.serverId);
    } else if (g && !g.rejected) {
      // Statut 200 (code posé par le téléphone, comme OFF-1) : `status: null` se lirait « Pas de réseau ».
      if (allowWait) return { wait: true, failure: { status: 200, code: WAITING_DEPENDENCY, message: null } };
    } else {
      dropped.push({
        name: g?.displayName ?? m.guestLabels[ref]?.name ?? '',
        code: g?.rejected?.code ?? DEPENDENCY_REJECTED,
      });
    }
  }
  return { wait: false, guestIds: [...ids], dropped };
}

/** §6.6 point 2 — corps complet ; `prayerTopics` SEULEMENT si le serveur les a rendus visibles (RG-JRN-10 / 13). */
function bodyOf(m: LocalMeeting, guestIds: string[]): MeetingRequest {
  const s = m.state;
  return {
    meetingDate: s.meetingDate,
    breadBreaking: s.breadBreaking,
    attendeeIds: s.attendeeIds,
    moduleId: s.chapterIds.length > 0 ? s.moduleId : null,
    chapterIds: s.chapterIds,
    guestIds,
    notes: s.notes,
    ...(m.prayerTopicsVisible && s.prayerTopics !== null ? { prayerTopics: s.prayerTopics } : {}),
  };
}

function partialOf(m: LocalMeeting, dropped: { name: string; code: string }[]): RejectedItem[] {
  if (dropped.length === 0) return [];
  return [
    {
      id: `${m.clientId}:guests`,
      clientId: m.clientId,
      kind: 'assembly.meetingGuests',
      rejectedAt: new Date().toISOString(),
      failure: { status: 200, code: dropped[0].code, message: null },
      summary: meetingSummary(m, true),
      lines: dropped.map((d) => ({ label: d.name, code: d.code })),
    },
  ];
}

/** §6.6 point 3 — suppression : `DELETE` (204 / 404 = succès) ; création tentée sans id → `POST` (rejeu) puis `DELETE`. */
async function sendDelete(item: OutboxItem, m: LocalMeeting, token: string): Promise<OutboxOutcome> {
  let serverId = m.serverId;
  if (!serverId) {
    const r = resolveGuests(m, false);
    if (r.wait) return { clientId: item.clientId, outcome: 'retry', failure: r.failure };
    try {
      await markPostAttempted(m.clientId);
      const res = await createMeetingIdempotent(m.unitId, { ...bodyOf(m, r.guestIds), clientId: m.clientId }, pinned(token));
      serverId = res.detail.id;
      await setMeetingServer(m.clientId, serverId, meetingStamp(res.detail));
    } catch (e) {
      // Déjà supprimée côté serveur : le but est atteint.
      if (statusOf(e) === 422 && codeOf(e) === 'MEETING_DELETED') {
        await meetingGone(m.clientId);
        return done(item.clientId);
      }
      return fail('meeting', item.clientId, e);
    }
  }
  try {
    await deleteMeeting(serverId, pinned(token));
  } catch (e) {
    if (statusOf(e) !== 404) return fail('meeting', item.clientId, e);
  }
  await removeMeetingEcho(item.ownerId, m.unitId, serverId);
  await meetingGone(m.clientId);
  return done(item.clientId);
}

/**
 * §6.6 point 5 — `PATCH` avec l'identifiant d'opération (tiré et PERSISTÉ avant l'envoi s'il manque) et la base connue.
 * Écart §14.A : si l'opération courante a déjà servi pour un AUTRE état (réponse perdue puis modification), elle est
 * rejouée telle quelle (le serveur répond 200 sans rien réécrire si elle avait été appliquée) PUIS suivie d'un PATCH
 * neuf sur la base de l'écho — la dernière saisie arrive toujours, sans faux conflit.
 */
async function patch(
  m: LocalMeeting,
  serverId: string,
  body: MeetingRequest,
  token: string,
  sent: string,
  base: string | null,
  forceFresh: boolean,
): Promise<MeetingDetail> {
  const reuse = !forceFresh && !!m.opId;
  const opId = reuse ? m.opId! : newEventClientId();
  if (!reuse) await setMeetingOp(m.clientId, opId, sent);
  const first = await updateMeeting(
    serverId,
    { ...body, clientId: opId, ...(base ? { baseUpdatedAt: base } : {}) },
    pinned(token),
  );
  if (!reuse || m.opChangedAt === sent) return first;
  const followOp = newEventClientId();
  await setMeetingOp(m.clientId, followOp, sent);
  const echoBase = meetingStamp(first);
  return updateMeeting(
    serverId,
    { ...body, clientId: followOp, ...(echoBase ? { baseUpdatedAt: echoBase } : {}) },
    pinned(token),
  );
}

async function sendMeeting(item: OutboxItem, token: string): Promise<OutboxOutcome> {
  const m = findLocalMeeting(item.clientId);
  if (!m) return done(item.clientId);
  if (m.deleted) return sendDelete(item, m, token);
  if (m.acceptedChangedAt === m.changedAt && m.serverId) return done(item.clientId);
  const sent = m.changedAt;

  const r = resolveGuests(m, true);
  if (r.wait) return { clientId: item.clientId, outcome: 'retry', failure: r.failure };
  const body = bodyOf(m, r.guestIds);

  let serverId = m.serverId;
  let base = m.baseUpdatedAt;
  let echo: MeetingDetail | null = null;
  let forceFresh = false;

  if (!serverId) {
    // §6.6 point 4 — création idempotente (même `clientId` à chaque essai).
    try {
      await markPostAttempted(m.clientId);
      const res = await createMeetingIdempotent(m.unitId, { ...body, clientId: m.clientId }, pinned(token));
      serverId = res.detail.id;
      base = meetingStamp(res.detail);
      await setMeetingServer(m.clientId, serverId, base);
      if (res.created) {
        echo = res.detail;
      } else {
        // 200 = rejeu : l'état envoyé n'a peut-être pas été appliqué (A4) → PATCH aussitôt, opération neuve.
        forceFresh = true;
      }
    } catch (e) {
      return fail('meeting', item.clientId, e);
    }
  }

  if (!echo) {
    try {
      echo = await patch(m, serverId, body, token, sent, base, forceFresh);
    } catch (e) {
      // 422 MEETING_CHANGED_SINCE (conflit, A6), 404 (supprimé ailleurs, A9) → refus par le classement standard.
      return fail('meeting', item.clientId, e);
    }
  }

  await writeMeetingEcho(item.ownerId, echo);
  if (r.dropped.length > 0) await setDroppedGuests(m.clientId, r.dropped);
  const partial = partialOf(m, r.dropped);
  await meetingAccepted(m.clientId, sent, echo.id, meetingStamp(echo));
  return done(item.clientId, partial);
}

export const assemblyOutboxHandler: OutboxHandler = {
  kinds: ['assembly.guest', 'assembly.meeting'],
  order: (kind) => ORDER[kind] ?? 299,
  maxBatch: 1,
  async send(items: OutboxItem[], token: string): Promise<OutboxOutcome[]> {
    const out: OutboxOutcome[] = [];
    // `maxBatch: 1` : un seul élément ; la boucle garde le contrat du socle si le lot venait à grossir.
    for (const item of items) {
      // D-HL-30 (JP 07/12, avenant A3) : magasin pas (encore) chargé — ou disque illisible — pour ce compte : l'élément
      // attend (jamais `done` sur un objet « disparu » d'un magasin lu vide, RG-HL-51).
      if (!(await assemblyLocalStore.ensureLoaded(item.ownerId))) {
        out.push({ clientId: item.clientId, outcome: 'retry', failure: { status: null, code: null, message: null } });
        continue;
      }
      out.push(item.kind === 'assembly.guest' ? await sendGuest(item, token) : await sendMeeting(item, token));
    }
    return out;
  },
};
