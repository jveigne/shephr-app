import { apiClient } from '@/services/apiClient';
import { SYNC_TIMEOUT_MS } from '@/services/offline/network';
import {
  registerOutboxHandler,
  type OutboxHandler,
  type OutboxItem,
  type OutboxKind,
  type OutboxOutcome,
  type RejectedItem,
} from '@/services/offline/outbox';
import {
  applySyncResult,
  ensureStudyLocalLoaded,
  findCopy,
  findPilot,
  markRejected,
  summaryForPartial,
  type LocalCopy,
  type LocalPilotSession,
} from '@/services/offline/studyLocal';
import type {
  StudyOfflineAnswer,
  StudyOfflineSyncItem,
  StudyOfflineSyncResponse,
  StudyOfflineSyncResult,
} from '@/services/offline/studyPackage';
import { trimToNull } from '@/utils/studyScoring';

/**
 * D-HL-10 / RG-HL-31..33 (JP 07/12, chantier « hors-ligne total », lot OFF-1, contrat 07_12_2026/02 §7.8) —
 * GESTIONNAIRE DE FILE de l'Étude : séances du pilote d'abord (une copie de membre se rattache alors à la séance du
 * dirigeant), puis copies, puis rattrapages ; lots de 5 ; corps construits AU MOMENT DE L'ENVOI depuis les
 * enregistrements locaux (la dernière saisie part, jamais une version figée à la mise en file).
 *
 * <p>Statut par élément (§5.4) : ACCEPTED / DUPLICATE → écho local (séance, copie, note du serveur) ; REJECTED →
 * « Non synchronisé » avec la raison, données gardées ; RETRY → nouvel essai espacé ; un objet local disparu (annulé,
 * retiré) → `done` sans envoi. Refus PARTIELS (réponses, copies papier) → entrées à part de « Non synchronisé ».
 */

const OFFLINE_SYNC = '/api/church/assembly/study/offline/sync';

// D-HL-15 (JP 07/12, avenant A1) : la liste des genres s'étend aux lots OFF-2..5 ; l'Étude ne range que les siens.
type StudyKind = 'study.pilot' | 'study.copy' | 'study.catchUp';
const KIND_ORDER: Record<StudyKind, number> = { 'study.pilot': 10, 'study.copy': 20, 'study.catchUp': 30 };

/** `POST …/study/offline/sync`, jeton épinglé (`Authorization` explicite), délai {@link SYNC_TIMEOUT_MS}. */
export async function syncStudyItems(items: StudyOfflineSyncItem[], token: string): Promise<StudyOfflineSyncResponse> {
  const { data } = await apiClient.post<StudyOfflineSyncResponse>(
    OFFLINE_SYNC,
    { items },
    { headers: { Authorization: `Bearer ${token}` }, timeout: SYNC_TIMEOUT_MS },
  );
  return { serverTime: data?.serverTime ?? new Date().toISOString(), results: data?.results ?? [] };
}

/**
 * TOUTES les réponses locales, effacements compris (valeurs nulles = effacement, §5.3). Le texte, gardé brut sur le
 * téléphone pendant la frappe, est rogné ici comme le ferait `normalize` du serveur (revue OFF-1, JP 07/12).
 */
function answersOf(c: LocalCopy): StudyOfflineAnswer[] {
  return Object.values(c.answers).map((a) => ({
    questionId: a.questionId,
    questionNumber: a.questionNumber,
    valueText: trimToNull(a.valueText),
    valueOptions: a.valueOptions && a.valueOptions.length > 0 ? a.valueOptions : null,
    done: a.done,
    answeredAt: a.answeredAt,
    verdict: a.verdict,
    reviewedAt: a.reviewedAt,
  }));
}

function pilotItem(p: LocalPilotSession): StudyOfflineSyncItem {
  return {
    clientId: p.clientId,
    kind: 'PILOT',
    pilot: {
      sessionId: p.sessionId ?? p.server?.sessionId ?? null,
      unitId: p.unitId,
      chapterId: p.chapterId,
      meetingDate: p.meetingDate,
      startQuestionNumber: p.startQuestionNumber,
      lastQuestionNumber: p.lastQuestionNumber,
      openedAt: p.openedAt,
      correctionAt: p.correctionAt,
      finishedAt: p.finishedAt,
      paperCopies: Object.values(p.paperCopies).map((x) => ({ userId: x.userId, guestId: x.guestId, score: x.score })),
    },
  };
}

function copyItem(c: LocalCopy): StudyOfflineSyncItem {
  if (c.mode === 'CATCH_UP') {
    return {
      clientId: c.clientId,
      kind: 'CATCH_UP',
      catchUp: { sessionId: (c.sessionId ?? c.server?.sessionId)!, submit: c.submitRequested, answers: answersOf(c) },
    };
  }
  return {
    clientId: c.clientId,
    kind: 'COPY',
    copy: {
      sessionId: c.sessionId ?? c.server?.sessionId ?? null,
      unitId: c.unitId,
      chapterId: c.chapterId,
      meetingDate: c.meetingDate,
      firstQuestionNumber: c.firstQuestionNumber,
      lastQuestionNumber: c.lastQuestionNumber,
      correctionStartedAt: c.correctionStartedAt,
      answers: answersOf(c),
    },
  };
}

function partials(clientId: string, r: StudyOfflineSyncResult, pilot: LocalPilotSession | undefined): RejectedItem[] {
  const out: RejectedItem[] = [];
  const at = new Date().toISOString();
  if (r.refusedAnswers?.length) {
    out.push({
      id: `${clientId}:answers`,
      clientId,
      kind: 'study.answers',
      rejectedAt: at,
      failure: { status: 200, code: r.refusedAnswers[0].code, message: null },
      summary: summaryForPartial(clientId, 'study.answers'),
      lines: r.refusedAnswers.map((x) => ({ label: `Q${x.questionNumber ?? '?'}`, code: x.code })),
    });
  }
  if (r.refusedPaperCopies?.length) {
    const nameOf = (x: { userId: string | null; guestId: string | null }) => {
      const key = x.userId ? `u:${x.userId}` : `g:${x.guestId}`;
      return pilot?.paperCopies[key]?.displayName ?? '?';
    };
    out.push({
      id: `${clientId}:paper`,
      clientId,
      kind: 'study.paperCopies',
      rejectedAt: at,
      failure: { status: 200, code: r.refusedPaperCopies[0].code, message: null },
      summary: summaryForPartial(clientId, 'study.paperCopies'),
      lines: r.refusedPaperCopies.map((x) => ({ label: nameOf(x), code: x.code })),
    });
  }
  return out;
}

export const studyOutboxHandler: OutboxHandler = {
  kinds: ['study.pilot', 'study.copy', 'study.catchUp'],
  order: (kind: OutboxKind) => KIND_ORDER[kind as StudyKind] ?? 99,
  maxBatch: 5,
  async send(items: OutboxItem[], token: string): Promise<OutboxOutcome[]> {
    const outcomes: OutboxOutcome[] = [];
    const body: StudyOfflineSyncItem[] = [];
    /** `changedAt` local de l'état envoyé (écho « à jour », §7.6). */
    const sentChangedAt = new Map<string, string>();
    for (const item of items) {
      // D-HL-40 (a) (JP 08/12, lot OFF-6) : magasin non chargé (lecture du disque en panne) → l'élément ATTEND, jamais
      // `done` (un objet « introuvable » dans un magasin non lu n'est pas un objet retiré — RG-HL-51).
      if (!(await ensureStudyLocalLoaded(item.ownerId))) {
        outcomes.push({
          clientId: item.clientId,
          outcome: 'retry',
          failure: { status: 200, code: 'OFFLINE_DISK_READ', message: null },
        });
        continue;
      }
      const local = item.kind === 'study.pilot' ? findPilot(item.clientId) : findCopy(item.clientId);
      if (!local) {
        outcomes.push({ clientId: item.clientId, outcome: 'done' });
        continue;
      }
      if (item.kind !== 'study.pilot') {
        const c = local as LocalCopy;
        // Rattrapage sans séance connue, ou copie migrée sans aucun contexte : rien d'envoyable (jamais de perte :
        // l'objet reste sur le téléphone, l'élément attend que l'écran de séance complète son contexte).
        if ((c.mode === 'CATCH_UP' && !(c.sessionId ?? c.server?.sessionId)) || (!c.sessionId && !c.unitId)) {
          outcomes.push({
            clientId: item.clientId,
            outcome: 'retry',
            failure: { status: 200, code: 'STUDY_OFFLINE_INVALID_ITEM', message: null },
          });
          continue;
        }
      }
      sentChangedAt.set(item.clientId, local.changedAt);
      body.push(item.kind === 'study.pilot' ? pilotItem(local as LocalPilotSession) : copyItem(local as LocalCopy));
    }
    if (body.length === 0) return outcomes;

    const res = await syncStudyItems(body, token);
    const byId = new Map(res.results.map((r) => [r.clientId, r]));
    for (const sent of body) {
      const r = byId.get(sent.clientId);
      if (!r) {
        outcomes.push({ clientId: sent.clientId, outcome: 'retry', failure: { status: 200, code: null, message: null } });
        continue;
      }
      if (r.status === 'ACCEPTED' || r.status === 'DUPLICATE') {
        const pilot = sent.kind === 'PILOT' ? findPilot(sent.clientId) : undefined;
        const partial = partials(sent.clientId, r, pilot);
        await applySyncResult(sent.clientId, r, sentChangedAt.get(sent.clientId)!);
        outcomes.push({ clientId: sent.clientId, outcome: 'done', ...(partial.length ? { partial } : {}) });
      } else if (r.status === 'REJECTED') {
        const failure = { status: 200, code: r.code, message: r.message, details: r.details };
        await markRejected(sent.clientId, failure);
        outcomes.push({ clientId: sent.clientId, outcome: 'reject', failure });
      } else {
        outcomes.push({ clientId: sent.clientId, outcome: 'retry', failure: { status: 200, code: r.code, message: r.message } });
      }
    }
    return outcomes;
  },
};

registerOutboxHandler(studyOutboxHandler);
