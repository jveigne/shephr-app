import { newEventClientId } from '@/services/eventQueue';
import { createLocalStore } from '@/services/offline/lotKit';
import type { OutboxSummary, SendFailure } from '@/services/offline/outbox';
import type { MemberCareStatus, MemberRecord } from '@/services/memberCareApi';
import {
  waitStoreReady,
  discardObject,
  findByClientId,
  isPendingObject,
  nextStamp,
  resendObject,
  safeTouch,
  type QueuedObject,
} from '@/services/offline/careKit';

/**
 * D-HL-25 (JP 07/12, lot OFF-5, contrat 07_12_2026/04 §8.1) — Member Care hors ligne : MAGASIN LOCAL `care.local`
 * (ressource d'écriture de l'`ownedStore`, gardée à la déconnexion, purgée si un autre compte prend le téléphone).
 *
 * <p>Note et statut d'une fiche sont deux objets distincts PAR MEMBRE ; le dernier écrivain gagne : un nouvel
 * enregistrement réécrit l'objet (même `clientId` tant qu'il existe), si bien que trois changements de statut hors ligne
 * n'envoient que le dernier (avec sa note) — les statuts intermédiaires n'entrent pas dans l'historique (limite
 * assumée, Q18). Les droits restent ceux du serveur : `canEdit` de la dernière fiche reçue décide des boutons, et le
 * serveur tranche à l'envoi (403 `HIERARCHIE_SUIVI` → « Non envoyé », verrou Caleb à l'écran).
 */

export interface LocalCareNote extends QueuedObject {
  userId: string;
  unitId: string;
  memberName: string;
  /** null = note effacée (UpdateNoteRequest). */
  note: string | null;
}

export interface LocalCareStatus extends QueuedObject {
  userId: string;
  unitId: string;
  memberName: string;
  statusId: string;
  statusLabel: string;
  /** Note du changement de statut (historisée par le serveur), null sans note. */
  note: string | null;
}

/** `type` (et non `interface`) : assignable aux collections génériques de `careKit`. */
export type CareLocal = {
  /** Clé : userId du membre. */
  notes: Record<string, LocalCareNote>;
  /** Clé : userId du membre. */
  statuses: Record<string, LocalCareStatus>;
};

function isCareLocal(v: unknown): v is CareLocal {
  const o = v as Partial<CareLocal> | null;
  return !!o && typeof o === 'object' && !!o.notes && typeof o.notes === 'object' && !!o.statuses && typeof o.statuses === 'object';
}

export const careStore = createLocalStore<CareLocal>('care.local', () => ({ notes: {}, statuses: {} }), isCareLocal);

export function noteSummary(o: Pick<LocalCareNote, 'memberName'>): OutboxSummary {
  return { titleKey: 'offline.care.kinds.note', params: { name: o.memberName } };
}

export function statusSummary(o: Pick<LocalCareStatus, 'memberName' | 'statusLabel'>): OutboxSummary {
  return { titleKey: 'offline.care.kinds.status', params: { name: o.memberName, status: o.statusLabel } };
}

/** Note de la fiche : écrite sur le téléphone puis mise en file (RG-HL-41). Vide = effacée. */
export async function saveLocalCareNote(record: MemberRecord, note: string): Promise<void> {
  const trimmed = note.trim();
  // Revue 07/12 : magasin pas encore chargé → attendre, puis LEVER (l'écran garde la saisie), jamais un « ok » muet.
  if (!(await waitStoreReady(careStore))) throw new Error('CARE_LOCAL_NOT_READY');
  let saved: LocalCareNote | null = null;
  // D-HL-31 (JP 07/12) : disque plein → annulé, l'écran garde la saisie (RG-HL-52).
  const kept = await careStore.commit((value) => {
    const prev = value.notes[record.userId];
    // Un objet refusé repart sous le même clientId (sa raison est levée par la nouvelle saisie).
    const next: LocalCareNote = {
      clientId: prev?.clientId ?? newEventClientId(),
      userId: record.userId,
      unitId: record.unitId,
      memberName: record.fullName,
      note: trimmed || null,
      changedAt: nextStamp(prev?.changedAt),
      acceptedChangedAt: prev?.acceptedChangedAt ?? null,
      rejected: null,
    };
    saved = next;
    return { ...value, notes: { ...value.notes, [record.userId]: next } };
  });
  const s = saved as LocalCareNote | null;
  if (!kept || !s) throw new Error('CARE_LOCAL_NOT_SAVED');
  await safeTouch({ clientId: s.clientId, kind: 'care.note', summary: noteSummary(s) });
}

/** Statut (+ note du changement) : écrit sur le téléphone puis mis en file ; le dernier remplace le précédent (D-HL-25). */
export async function saveLocalCareStatus(record: MemberRecord, status: MemberCareStatus, note: string): Promise<void> {
  const trimmed = note.trim();
  // Revue 07/12 : magasin pas encore chargé → attendre, puis LEVER (l'écran garde la saisie), jamais un « ok » muet.
  if (!(await waitStoreReady(careStore))) throw new Error('CARE_LOCAL_NOT_READY');
  let saved: LocalCareStatus | null = null;
  // D-HL-31 (JP 07/12) : disque plein → annulé, l'écran garde la saisie (RG-HL-52).
  const kept = await careStore.commit((value) => {
    const prev = value.statuses[record.userId];
    const next: LocalCareStatus = {
      clientId: prev?.clientId ?? newEventClientId(),
      userId: record.userId,
      unitId: record.unitId,
      memberName: record.fullName,
      statusId: status.id,
      statusLabel: status.label,
      note: trimmed || null,
      changedAt: nextStamp(prev?.changedAt),
      acceptedChangedAt: prev?.acceptedChangedAt ?? null,
      rejected: null,
    };
    saved = next;
    return { ...value, statuses: { ...value.statuses, [record.userId]: next } };
  });
  const s = saved as LocalCareStatus | null;
  if (!kept || !s) throw new Error('CARE_LOCAL_NOT_SAVED');
  await safeTouch({ clientId: s.clientId, kind: 'care.status', summary: statusSummary(s) });
}

/** « Renvoyer » (RG-HL-44). */
export async function resendCareObject(clientId: string): Promise<void> {
  const found = findByClientId(careStore.get().value, clientId);
  if (!found) return;
  if (found.collection === 'notes') {
    await resendObject(careStore, clientId, 'care.note', noteSummary(found.object as LocalCareNote));
  } else {
    await resendObject(careStore, clientId, 'care.status', statusSummary(found.object as LocalCareStatus));
  }
}

/** « Retirer » (RG-HL-44) — false si un envoi est en vol ou si une version a déjà été acceptée. */
export function discardCareObject(clientId: string): Promise<boolean> {
  return discardObject(careStore, clientId);
}

/** Ce qui est encore sur le téléphone pour un membre (en attente ou refusé). */
export interface CareOverlay {
  note: LocalCareNote | null;
  status: LocalCareStatus | null;
  /** Au moins un objet en attente d'envoi. */
  pending: boolean;
  /** Premier refus à afficher. */
  rejected: { clientId: string; failure: SendFailure } | null;
}

export function careOverlay(value: CareLocal, userId: string): CareOverlay {
  const note = value.notes[userId] ?? null;
  const status = value.statuses[userId] ?? null;
  const rejectedObj = [note, status].find((o) => o?.rejected) ?? null;
  return {
    note,
    status,
    pending: isPendingObject(note) || isPendingObject(status),
    rejected: rejectedObj?.rejected ? { clientId: rejectedObj.clientId, failure: rejectedObj.rejected } : null,
  };
}

/** Ligne de liste vue avec ce qui attend encore (statut et note locaux à la place de ceux du serveur). */
export function overlayRecord(record: MemberRecord, overlay: CareOverlay, statuses: MemberCareStatus[]): MemberRecord {
  let out = record;
  if (overlay.status) {
    const s = statuses.find((x) => x.id === overlay.status!.statusId);
    out = {
      ...out,
      currentStatusId: overlay.status.statusId,
      currentStatusLabel: overlay.status.statusLabel,
      currentStatusColor: s?.color ?? out.currentStatusColor,
    };
  }
  if (overlay.note) out = { ...out, note: overlay.note.note };
  return out;
}
