import { keptUntilRemoved } from '@/utils/closedOnDate';
import { newEventClientId } from '@/services/eventQueue';
import {
  getOutboxSnapshot,
  dismissRejected,
  removeFromOutbox,
  subscribeOutbox,
  touchOutbox,
  type OutboxSnapshot,
  type OutboxSummary,
  type SendFailure,
} from '@/services/offline/outbox';
import { createLocalStore, isLocalRef, localRef, refClientId } from '@/services/offline/lotKit';
import type { MyProgressResponse, PledgeResponse, ProgressResponse } from '@/services/goalsApi';
import { fmtDate, parseLocalDate } from '@/utils/format';

/**
 * D-HL-16 / D-HL-23 / D-HL-24 (JP 07/12, chantier « hors-ligne total », lot OFF-4, contrat 07_12_2026/04 §7.4) —
 * ÉCRITURES LOCALES des objectifs PERSONNELS (membre, et dirigeant pour ses propres objectifs) : engagement, avancement
 * (ajout, correction, suppression) et soumission sont d'abord écrits sur le téléphone (ressource d'écriture
 * `goals.local` de l'`ownedStore`, gardée à la déconnexion pour le même compte), PUIS mis en file (`touchOutbox`). Le
 * corps est construit à l'envoi depuis ce magasin (RG-HL-43, `services/offline/goals.ts`).
 *
 * <p>⚠ Rien n'est recalculé ici : `editable` / `editableUntil` / `locked` restent ceux du SERVEUR (dernière valeur
 * reçue) ; la date limite (RG-BQ-07), RG-11 et le verrou de soumission sont tranchés par le serveur à l'envoi, un refus
 * devenant « Non envoyé » (D-HL-18) — jamais une perte silencieuse.
 */

// ─── Types (contrat §7.4) ─────────────────────────────────────────────────────────────────────

/** Un par (année, catégorie) ; `clientId` STABLE tant qu'il existe. */
export interface LocalPledge {
  clientId: string;
  year: number;
  categoryId: string;
  categoryName: string;
  targetAmount: number | null;
  targetCount: number | null;
  changedAt: string;
  acceptedChangedAt: string | null;
  rejected: SendFailure | null;
}

export interface LocalProgress {
  /** add : envoyé au serveur (D-HL-23) ; update / delete : identifiant d'opération (local). */
  clientId: string;
  op: 'add' | 'update' | 'delete';
  year: number;
  categoryId: string;
  categoryName: string;
  /** update / delete : id SERVEUR ; add : posé à l'acceptation (écho). */
  progressId: string | null;
  amount: number | null;
  count: number | null;
  /** add : date LOCALE de la saisie (toujours envoyée — G5). */
  progressDate: string;
  note: string | null;
  /**
   * Écart §14.G (JP 07/12) : instant de la saisie (ISO), stable — `createdAt` affiché d'un ajout local (départage de
   * « dernier état » à date égale, Lot P1), `changedAt` bougeant à chaque correction.
   */
  enteredAt: string;
  changedAt: string;
  acceptedChangedAt: string | null;
  rejected: SendFailure | null;
}

export interface LocalSubmit {
  clientId: string;
  year: number;
  changedAt: string;
  acceptedChangedAt: string | null;
  rejected: SendFailure | null;
}

export interface GoalsLocal {
  pledges: Record<string, LocalPledge>;
  progress: Record<string, LocalProgress>;
  submits: Record<string, LocalSubmit>;
}

export type LocalGoalsObject =
  | { kind: 'goals.pledge'; value: LocalPledge }
  | { kind: 'goals.progress'; value: LocalProgress }
  | { kind: 'goals.submit'; value: LocalSubmit };

const RESOURCE = 'goals.local';

/** Ressources de CACHE du lot (contrat §7.3) et leur fraîcheur. */
export const GOALS_ACTIVE_RESOURCE = 'goals.active';
export const goalsPledgesResource = (year: number) => `goals.pledges.${year}`;
export const goalsProgressResource = (year: number) => `goals.progress.${year}`;
export const GOALS_ACTIVE_MAX_AGE_MS = 6 * 3600_000;
export const GOALS_YEAR_MAX_AGE_MS = 10 * 60_000;
const REJECTED_TTL_MS = 30 * 24 * 3600_000; // Q12

function emptyGoalsLocal(): GoalsLocal {
  return { pledges: {}, progress: {}, submits: {} };
}

function isGoalsLocal(v: unknown): v is GoalsLocal {
  const o = v as Partial<GoalsLocal> | null;
  const rec = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x);
  return !!o && rec(o.pledges) && rec(o.progress) && rec(o.submits);
}

export const goalsLocal = createLocalStore<GoalsLocal>(RESOURCE, emptyGoalsLocal, isGoalsLocal);

// ─── Outils ───────────────────────────────────────────────────────────────────────────────────

/** Horodatage strictement postérieur à `previous` (RG-HL-41). */
function nextStamp(previous: string | null): string {
  let t = Date.now();
  const prev = previous ? Date.parse(previous) : NaN;
  if (!Number.isNaN(prev) && t <= prev) t = prev + 1;
  return new Date(t).toISOString();
}

export function findLocalGoalsObject(local: GoalsLocal, clientId: string): LocalGoalsObject | null {
  if (local.pledges[clientId]) return { kind: 'goals.pledge', value: local.pledges[clientId] };
  if (local.progress[clientId]) return { kind: 'goals.progress', value: local.progress[clientId] };
  if (local.submits[clientId]) return { kind: 'goals.submit', value: local.submits[clientId] };
  return null;
}

function allObjects(local: GoalsLocal): LocalGoalsObject[] {
  return [
    ...Object.values(local.pledges).map((value) => ({ kind: 'goals.pledge' as const, value })),
    ...Object.values(local.progress).map((value) => ({ kind: 'goals.progress' as const, value })),
    ...Object.values(local.submits).map((value) => ({ kind: 'goals.submit' as const, value })),
  ];
}

function withoutId(local: GoalsLocal, clientId: string): GoalsLocal {
  const { [clientId]: _p, ...pledges } = local.pledges;
  const { [clientId]: _g, ...progress } = local.progress;
  const { [clientId]: _s, ...submits } = local.submits;
  return { pledges, progress, submits };
}

/** RG-HL-49 — résumé lisible hors ligne dans « Synchronisation » (noms et dates déjà mis en forme). */
export function summaryOf(o: LocalGoalsObject): OutboxSummary {
  if (o.kind === 'goals.pledge') {
    return { titleKey: 'offline.goals.kinds.pledge', params: { category: o.value.categoryName, year: o.value.year } };
  }
  if (o.kind === 'goals.submit') {
    return { titleKey: 'offline.goals.kinds.submit', params: { year: o.value.year } };
  }
  const p = o.value;
  if (p.op === 'add') {
    return {
      titleKey: 'offline.goals.kinds.progressAdd',
      params: { category: p.categoryName, date: fmtDate(parseLocalDate(p.progressDate)) },
    };
  }
  return {
    titleKey: p.op === 'update' ? 'offline.goals.kinds.progressUpdate' : 'offline.goals.kinds.progressDelete',
    params: { category: p.categoryName },
  };
}

/**
 * Mise en file APRÈS l'écriture de `goals.local` (RG-HL-41). Un échec (déconnexion entre les deux étapes →
 * OUTBOX_NO_OWNER) n'est pas propagé : le magasin fait foi et {@link reconcileGoalsLocal} remet en file à la prochaine
 * prise de possession (RG-HL-42).
 */
async function safeTouch(o: LocalGoalsObject): Promise<void> {
  try {
    await touchOutbox({ clientId: o.value.clientId, kind: o.kind, summary: summaryOf(o) });
  } catch {
    // Rattrapé par la remise en file de la prise de possession.
  }
}

/** Le magasin doit appartenir au compte de la session (chargé par le crochet `claim`). */
function requireReady(): void {
  if (!goalsLocal.get().ownerId) throw new Error('GOALS_LOCAL_NOT_READY');
}

/**
 * D-HL-31 (JP 07/12, avenant A3) : saisie d'un écran gardée sur le disque, sinon annulée et LEVÉE (l'écran garde la
 * saisie et dit « Échec de l'enregistrement ») — jamais mise en file sans copie sur le disque (RG-HL-52).
 */
async function commitOrThrow(mutator: (local: GoalsLocal) => GoalsLocal): Promise<void> {
  if (!(await goalsLocal.commit(mutator))) throw new Error('GOALS_LOCAL_NOT_SAVED');
}

/**
 * Un AJOUT local a-t-il déjà été tenté ? (contrat §7.4 : un ajout déjà tenté et non confirmé n'est ni modifiable ni
 * supprimable — le serveur l'a peut-être accepté sans que la réponse arrive.) Jamais tenté = en file, sans échec
 * noté, sans essai ni envoi accepté, et aucun vidage en cours.
 */
export function isTried(clientId: string, snap: OutboxSnapshot = getOutboxSnapshot()): boolean {
  const item = snap.pending.find((p) => p.clientId === clientId);
  if (!item) return snap.rejected.some((r) => r.clientId === clientId);
  return item.lastFailure !== null || item.attempts > 0 || item.sentChangedAt !== null || snap.syncing;
}

export type LocalWriteResult = 'saved' | 'sending';

// ─── Mutations (écrans) ───────────────────────────────────────────────────────────────────────

/** Engagement (upsert serveur, clé catégorie × année) : un seul objet local par (année, catégorie). */
export async function saveLocalPledge(input: {
  year: number;
  categoryId: string;
  categoryName: string;
  targetAmount: number | null;
  targetCount: number | null;
}): Promise<LocalWriteResult> {
  requireReady();
  let saved: LocalPledge | null = null;
  await commitOrThrow((local) => {
    const existing = Object.values(local.pledges).find(
      (p) => p.year === input.year && p.categoryId === input.categoryId,
    );
    const pledge: LocalPledge = {
      clientId: existing?.clientId ?? newEventClientId(),
      year: input.year,
      categoryId: input.categoryId,
      categoryName: input.categoryName,
      targetAmount: input.targetAmount,
      targetCount: input.targetCount,
      changedAt: nextStamp(existing?.changedAt ?? null),
      acceptedChangedAt: existing?.acceptedChangedAt ?? null,
      rejected: null,
    };
    saved = pledge;
    return { ...local, pledges: { ...local.pledges, [pledge.clientId]: pledge } };
  });
  if (saved) await safeTouch({ kind: 'goals.pledge', value: saved });
  return 'saved';
}

/** Nouvel avancement (D-HL-23) : `clientId` envoyé au serveur, `progressDate` = date locale de la saisie. */
export async function addLocalProgress(input: {
  year: number;
  categoryId: string;
  categoryName: string;
  amount: number | null;
  count: number | null;
  progressDate: string;
  note: string | null;
}): Promise<LocalWriteResult> {
  requireReady();
  const now = nextStamp(null);
  const progress: LocalProgress = {
    clientId: newEventClientId(),
    op: 'add',
    year: input.year,
    categoryId: input.categoryId,
    categoryName: input.categoryName,
    progressId: null,
    amount: input.amount,
    count: input.count,
    progressDate: input.progressDate,
    note: input.note,
    enteredAt: now,
    changedAt: now,
    acceptedChangedAt: null,
    rejected: null,
  };
  await commitOrThrow((local) => ({ ...local, progress: { ...local.progress, [progress.clientId]: progress } }));
  await safeTouch({ kind: 'goals.progress', value: progress });
  return 'saved';
}

/**
 * Correction d'un avancement : `id` = id du SERVEUR (objet `update`, réutilisé s'il en existe déjà un pour ce
 * `progressId`) ou `l-{clientId}` d'un ajout local JAMAIS tenté (modification en place). Ajout déjà tenté → 'sending'.
 */
export async function updateLocalProgress(
  id: string,
  input: { year: number; categoryId: string; categoryName: string; amount: number | null; count: number | null; note: string | null },
): Promise<LocalWriteResult> {
  requireReady();
  const localId = refClientId(id);
  let saved: LocalProgress | null = null;
  if (localId) {
    if (isTried(localId)) return 'sending';
    await commitOrThrow((local) => {
      const p = local.progress[localId];
      if (!p) return local;
      saved = { ...p, amount: input.amount, count: input.count, note: input.note, changedAt: nextStamp(p.changedAt), rejected: null };
      return { ...local, progress: { ...local.progress, [localId]: saved } };
    });
  } else {
    await commitOrThrow((local) => {
      const existing = Object.values(local.progress).find((p) => p.op === 'update' && p.progressId === id);
      const now = nextStamp(existing?.changedAt ?? null);
      saved = {
        clientId: existing?.clientId ?? newEventClientId(),
        op: 'update',
        year: input.year,
        categoryId: input.categoryId,
        categoryName: input.categoryName,
        progressId: id,
        amount: input.amount,
        count: input.count,
        progressDate: existing?.progressDate ?? '',
        note: input.note,
        enteredAt: existing?.enteredAt ?? now,
        changedAt: now,
        acceptedChangedAt: existing?.acceptedChangedAt ?? null,
        rejected: null,
      };
      return { ...local, progress: { ...local.progress, [saved.clientId]: saved } };
    });
  }
  if (saved) await safeTouch({ kind: 'goals.progress', value: saved });
  return 'saved';
}

/**
 * Suppression d'un avancement. Ajout local jamais tenté : retiré de la file puis du magasin (`removeFromOutbox`
 * faux → 'sending'). Avancement du serveur : les corrections jamais tentées du même `progressId` sont d'abord
 * retirées, puis un objet `delete` est mis en file.
 */
export async function deleteLocalProgress(
  id: string,
  input: { year: number; categoryId: string; categoryName: string },
): Promise<LocalWriteResult> {
  requireReady();
  const localId = refClientId(id);
  if (localId) {
    if (isTried(localId)) return 'sending';
    if (!(await removeFromOutbox(localId))) return 'sending';
    await commitOrThrow((local) => withoutId(local, localId));
    return 'saved';
  }
  const updates = Object.values(goalsLocal.get().value.progress).filter((p) => p.op === 'update' && p.progressId === id);
  const dropped: string[] = [];
  for (const u of updates) {
    if (u.rejected || (await removeFromOutbox(u.clientId))) dropped.push(u.clientId);
  }
  for (const d of dropped) {
    if (getOutboxSnapshot().rejected.some((r) => r.clientId === d)) await dismissRejected(d);
  }
  let saved: LocalProgress | null = null;
  await commitOrThrow((local) => {
    let next = local;
    dropped.forEach((d) => {
      next = withoutId(next, d);
    });
    const existing = Object.values(next.progress).find((p) => p.op === 'delete' && p.progressId === id);
    const now = nextStamp(existing?.changedAt ?? null);
    saved = {
      clientId: existing?.clientId ?? newEventClientId(),
      op: 'delete',
      year: input.year,
      categoryId: input.categoryId,
      categoryName: input.categoryName,
      progressId: id,
      amount: null,
      count: null,
      progressDate: '',
      note: null,
      enteredAt: existing?.enteredAt ?? now,
      changedAt: now,
      acceptedChangedAt: existing?.acceptedChangedAt ?? null,
      rejected: null,
    };
    return { ...next, progress: { ...next.progress, [saved.clientId]: saved } };
  });
  if (saved) await safeTouch({ kind: 'goals.progress', value: saved });
  return 'saved';
}

/** Soumission (RG-BQ-06) : envoyée APRÈS les engagements et avancements de la même année (D-HL-23). */
export async function submitLocal(year: number): Promise<LocalWriteResult> {
  requireReady();
  let saved: LocalSubmit | null = null;
  await commitOrThrow((local) => {
    const existing = Object.values(local.submits).find((s) => s.year === year);
    saved = {
      clientId: existing?.clientId ?? newEventClientId(),
      year,
      changedAt: nextStamp(existing?.changedAt ?? null),
      acceptedChangedAt: existing?.acceptedChangedAt ?? null,
      rejected: null,
    };
    return { ...local, submits: { ...local.submits, [saved.clientId]: saved } };
  });
  if (saved) await safeTouch({ kind: 'goals.submit', value: saved });
  return 'saved';
}

/** RG-HL-44 « Renvoyer » : même `clientId`, `changedAt` neuf, remis en file, refus levé de « Non synchronisé ». */
export async function resendLocal(clientId: string): Promise<void> {
  requireReady();
  let obj: LocalGoalsObject | null = null;
  await goalsLocal.update((local) => {
    const found = findLocalGoalsObject(local, clientId);
    if (!found) return local;
    const value = { ...found.value, rejected: null, changedAt: nextStamp(found.value.changedAt) };
    obj = { kind: found.kind, value } as LocalGoalsObject;
    if (found.kind === 'goals.pledge') return { ...local, pledges: { ...local.pledges, [clientId]: value as LocalPledge } };
    if (found.kind === 'goals.progress') return { ...local, progress: { ...local.progress, [clientId]: value as LocalProgress } };
    return { ...local, submits: { ...local.submits, [clientId]: value as LocalSubmit } };
  });
  if (!obj) return;
  // Mise en file AVANT le retrait du refus : l'objet n'est jamais ni en file ni refusé (sinon il serait supprimé).
  await safeTouch(obj);
  seenRejected.delete(clientId);
  try {
    await dismissRejected(clientId);
  } catch {
    // Le refus sera levé à l'acceptation (outbox.settle).
  }
}

/** RG-HL-44 « Retirer » : l'objet refusé est supprimé du téléphone (et de « Non synchronisé »). */
export async function removeLocal(clientId: string): Promise<boolean> {
  requireReady();
  if (!(await removeFromOutbox(clientId))) return false;
  await goalsLocal.update((local) => withoutId(local, clientId));
  seenRejected.delete(clientId);
  try {
    await dismissRejected(clientId);
  } catch {
    // Sans compte : rien à lever.
  }
  return true;
}

// ─── Réconciliation avec la file (RG-HL-42 / RG-HL-44) ────────────────────────────────────────

/** Objets dont le refus a été vu dans `outbox.rejected` : sa disparition = « Retirer » depuis « Synchronisation ». */
const seenRejected = new Set<string>();

/**
 * Aligne le magasin sur la file :
 * <ul>
 *   <li>refus présent dans la file, objet non marqué (et non modifié depuis) → `rejected` posé (« Non envoyé ») ;</li>
 *   <li>objet modifié APRÈS son refus, hors de la file → remis en file (la file retire un élément refusé même s'il a
 *       changé pendant l'envoi : la modification ne doit pas rester bloquée) ;</li>
 *   <li>refus retiré de « Non synchronisé » (vu puis disparu, ou absent au chargement) → objet supprimé ;</li>
 *   <li>`atLoad` (prise de possession) : tout objet ni à jour, ni refusé, ni en file → remis en file (RG-HL-42), et
 *       refus de plus de 30 jours purgés (Q12).</li>
 * </ul>
 */
export function reconcileGoalsLocal(atLoad: boolean): Promise<void> {
  const snap = getOutboxSnapshot();
  const { ownerId, value } = goalsLocal.get();
  if (!ownerId || snap.ownerId !== ownerId) return Promise.resolve();
  const inPending = new Set(snap.pending.map((p) => p.clientId));
  const inRejected = new Map(snap.rejected.filter((r) => r.id === r.clientId).map((r) => [r.clientId, r]));
  const now = Date.now();

  const mark = new Map<string, SendFailure>();
  const drop: string[] = [];
  const requeue: LocalGoalsObject[] = [];
  for (const o of allObjects(value)) {
    const id = o.value.clientId;
    const r = inRejected.get(id);
    if (o.value.rejected) {
      if (r) {
        seenRejected.add(id);
        if (atLoad && !keptUntilRemoved(o.value.rejected) && now - Date.parse(o.value.changedAt) > REJECTED_TTL_MS) drop.push(id);
      } else if ((seenRejected.has(id) || atLoad) && !inPending.has(id)) {
        drop.push(id);
      }
      continue;
    }
    if (inPending.has(id)) continue;
    if (r && Date.parse(r.rejectedAt) >= Date.parse(o.value.changedAt)) {
      mark.set(id, r.failure);
      seenRejected.add(id);
      continue;
    }
    const upToDate = o.value.acceptedChangedAt === o.value.changedAt;
    if (!upToDate && (r || atLoad)) requeue.push(o);
    else if (upToDate && atLoad) drop.push(id); // écho déjà écrit : rien à garder
  }
  if (mark.size === 0 && drop.length === 0 && requeue.length === 0) return Promise.resolve();
  return (async () => {
    if (mark.size > 0 || drop.length > 0) {
      await goalsLocal.update((local) => {
        let next = local;
        drop.forEach((id) => {
          next = withoutId(next, id);
          seenRejected.delete(id);
        });
        mark.forEach((failure, id) => {
          const found = findLocalGoalsObject(next, id);
          if (!found || found.value.rejected) return;
          const v = { ...found.value, rejected: failure };
          if (found.kind === 'goals.pledge') next = { ...next, pledges: { ...next.pledges, [id]: v as LocalPledge } };
          else if (found.kind === 'goals.progress') next = { ...next, progress: { ...next.progress, [id]: v as LocalProgress } };
          else next = { ...next, submits: { ...next.submits, [id]: v as LocalSubmit } };
        });
        return next;
      });
      // Refus purgés à 30 jours : retirés aussi de « Non synchronisé ».
      for (const id of drop) {
        if (inRejected.has(id)) {
          try {
            await dismissRejected(id);
          } catch {
            // idem
          }
        }
      }
    }
    for (const o of requeue) await safeTouch(o);
  })();
}

subscribeOutbox(() => {
  void reconcileGoalsLocal(false);
});

/** Oubli des mémoires liées au compte (crochet `release`). */
export function releaseGoalsLocal(): void {
  seenRejected.clear();
  goalsLocal.release();
}

// ─── Superposition (affichage, contrat §7.3) ──────────────────────────────────────────────────

export interface GoalsOverlay {
  pledges: PledgeResponse[];
  /** Avancements par engagement, superposés (ajouts locaux `l-…`, corrections appliquées, suppressions masquées). */
  progressByPledge: Record<string, ProgressResponse[]>;
  /** Catégories dont l'engagement affiché vient du téléphone (pastille « En attente d'envoi »). */
  pendingCategoryIds: Set<string>;
  /** Ids d'avancements affichés avec une écriture locale en attente (ajout, correction). */
  pendingProgressIds: Set<string>;
  /** Soumission locale non acceptée (affichée « Soumis — en attente d'envoi »). */
  submitPending: boolean;
  /** Objets locaux de l'année, refusés (« Non envoyé ») ou en attente, pour le bloc de l'écran. */
  items: LocalGoalsObject[];
}

const notAccepted = (o: { changedAt: string; acceptedChangedAt: string | null }) => o.acceptedChangedAt !== o.changedAt;

export function overlayGoals(
  year: number | null,
  serverPledges: PledgeResponse[],
  serverProgress: MyProgressResponse[],
  local: GoalsLocal,
): GoalsOverlay {
  const pendingCategoryIds = new Set<string>();
  const pendingProgressIds = new Set<string>();
  const items = allObjects(local).filter((o) => year != null && o.value.year === year);
  const live = <T extends { rejected: SendFailure | null; changedAt: string; acceptedChangedAt: string | null }>(o: T) =>
    !o.rejected && notAccepted(o);

  const submitPending = Object.values(local.submits).some((s) => s.year === year && live(s));

  // Engagements : valeur locale non acceptée à la place de celle du serveur ; pseudo-engagement sinon.
  const pledges: PledgeResponse[] = serverPledges.map((p) => ({ ...p }));
  for (const lp of Object.values(local.pledges)) {
    if (lp.year !== year || !live(lp)) continue;
    pendingCategoryIds.add(lp.categoryId);
    const i = pledges.findIndex((p) => p.categoryId === lp.categoryId);
    if (i >= 0) {
      pledges[i] = { ...pledges[i], targetAmount: lp.targetAmount, targetCount: lp.targetCount };
    } else {
      pledges.push({
        id: localRef(lp.clientId),
        goalId: '',
        categoryId: lp.categoryId,
        categoryCode: '',
        level: 'MEMBER',
        targetEntityId: '',
        year: lp.year,
        targetAmount: lp.targetAmount,
        targetCount: lp.targetCount,
        locked: false,
        lockedAt: null,
        createdById: null,
        createdByName: null,
        editableUntil: null,
        editable: true,
      });
    }
  }
  if (submitPending) {
    // Saisie après une soumission locale en attente : engagements non modifiables (comme `locked`).
    for (let i = 0; i < pledges.length; i++) pledges[i] = { ...pledges[i], locked: true, editable: false };
  }
  const pledgeIdOf = (categoryId: string) => pledges.find((p) => p.categoryId === categoryId)?.id ?? null;

  // Avancements du serveur, corrections et suppressions locales appliquées.
  const byPledge: Record<string, ProgressResponse[]> = {};
  const updates = new Map<string, LocalProgress>();
  const deletes = new Set<string>();
  for (const lp of Object.values(local.progress)) {
    if (!live(lp) || !lp.progressId) continue;
    if (lp.op === 'update') updates.set(lp.progressId, lp);
    else if (lp.op === 'delete') deletes.add(lp.progressId);
  }
  for (const sp of serverProgress) {
    if (deletes.has(sp.id)) continue;
    const u = updates.get(sp.id);
    // Note absente = inchangée côté serveur (PATCH sans `note`).
    const shown: ProgressResponse = u ? { ...sp, amount: u.amount, count: u.count, note: u.note ?? sp.note } : sp;
    if (u) pendingProgressIds.add(sp.id);
    (byPledge[sp.pledgeId] ??= []).push(shown);
  }
  // Ajouts locaux non acceptés (y compris acceptés puis modifiés : leur id serveur est connu).
  for (const lp of Object.values(local.progress)) {
    if (lp.op !== 'add' || lp.year !== year || !live(lp)) continue;
    if (lp.progressId && serverProgress.some((sp) => sp.id === lp.progressId)) {
      // Accepté, écho déjà dans le cache : valeurs locales appliquées sur la ligne du serveur.
      const list = Object.values(byPledge).find((l) => l.some((x) => x.id === lp.progressId));
      const idx = list?.findIndex((x) => x.id === lp.progressId) ?? -1;
      if (list && idx >= 0) list[idx] = { ...list[idx], amount: lp.amount, count: lp.count, note: lp.note ?? list[idx].note };
      pendingProgressIds.add(lp.progressId);
      continue;
    }
    const pledgeId = pledgeIdOf(lp.categoryId);
    if (!pledgeId) continue;
    const id = localRef(lp.clientId);
    pendingProgressIds.add(id);
    (byPledge[pledgeId] ??= []).push({
      id,
      pledgeId,
      amount: lp.amount,
      count: lp.count,
      progressDate: lp.progressDate,
      note: lp.note,
      recordedById: null,
      recordedByName: null,
      createdAt: lp.enteredAt,
      editableUntil: null,
      // Modifiable / supprimable tant qu'il n'a jamais été tenté (contrat §7.3) — recalculé à l'affichage.
      editable: !isTried(lp.clientId),
    });
  }
  return { pledges, progressByPledge: byPledge, pendingCategoryIds, pendingProgressIds, submitPending, items };
}

export { isLocalRef };
