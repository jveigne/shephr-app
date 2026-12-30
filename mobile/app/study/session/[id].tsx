import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
  Platform,
  Modal,
  ScrollView,
} from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { offersEnabled } from '@/services/offersSwitch';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Label from '@/components/Label';
import Button from '@/components/Button';
import ErrorBanner from '@/components/ErrorBanner';
import StudyQuestionList, {
  isAnswerable,
  isStudyAnswered,
  StudyMemberActions,
  StudyNotesText,
  studyRangeOf,
  topLevelOf,
  type StudyAnswerValue,
} from '@/components/StudyQuestionList';
import { colors, fonts, radii } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import {
  cancelStudySession,
  finishStudySession,
  getStudySession,
  startStudyCorrection,
  studyErrorCode,
  studyErrorMessage,
  type StudyQuestionView,
  type StudySessionDetail,
  type StudySessionSummary,
  type StudyVerdict,
} from '@/services/assemblyApi';
import {
  DIRECT_WRITE_TIMEOUT_MS,
  READ_TIMEOUT_MS,
  getNetworkSnapshot,
  isTransportFailure,
  useNetworkStatus,
} from '@/services/offline/network';
import { runSync } from '@/services/offline/orchestrator';
import {
  lessonByChapter,
  meetingDay,
  useStudyPackage,
  type StudyOfflineAssembly,
  type StudyOfflineLesson,
  type StudyOfflineState,
} from '@/services/offline/studyPackage';
import {
  discardLocalCopy,
  followServerSession,
  isLocalSynced,
  isStudyDiskFull,
  lessonFromDetail,
  openServerSessionCopy,
  pilotFinish,
  pilotStartCorrection,
  requestCatchUpSubmit,
  seedFromServerCopy,
  setLocalAnswer,
  setLocalVerdict,
  startLocalCorrection,
  startPilotSession,
  stubStudyUnit,
  useStudyLocal,
  useStudyWriteFailed,
  type LocalCopy,
} from '@/services/offline/studyLocal';
import { answerPoints, centsToPoints, isAnsweredValue, orderOfTopNumber, provisionalScore, rangeOf } from '@/utils/studyScoring';
import { fmtPoints } from '@/utils/format';
import { confirmDialog, notify } from '@/utils/dialogs';
import { goBack } from '@/utils/navigation';

/**
 * Étude de l'assemblée (plan 21/10, §6.3) — UNE SÉANCE, un seul écran en trois temps selon
 * `status` (RG-ETU-01) :
 * <ul>
 *   <li>*Répondre* (`REPONSES_OUVERTES`) — les questions de la leçon, compteur « 5 / 14 répondues ·
 *       enregistré ✓ » ;</li>
 *   <li>*Correction* (`CORRECTION`) — la saisie se verrouille côté téléphone (RG-ETU-03) ; on
 *       échange les téléphones : le voisin corrige la copie DU COMPTE CONNECTÉ (RG-ETU-10), les
 *       `PERSONNELLE` restent masquées (RG-ETU-08) ;</li>
 *   <li>*Ma note* (`TERMINEE`) — note / max, lien vers la progression.</li>
 * </ul>
 * Panneau DIRIGEANT (`leader`, D-ETU-07) : nombre de répondants, *Passer à la correction*,
 * *Annuler* (D-ETU-22, confirmation), avis restants, *Terminer*. Le dirigeant est aussi répondant
 * (D-ETU-06) ; il voit les réponses du manuel à la demande (RG-ETU-12).
 *
 * <p>D-ETU-35/36 (JP 23/10) : bloc repliable « Notes du dirigeant » dans le panneau (recommandations
 * de l'unité et de la leçon, actions des membres) ; à `TERMINEE`, « Cette semaine, chaque membre
 * doit : » pour tous les lecteurs (`memberActions`, envoyées par le serveur à ce moment-là).
 *
 * <p>D-ETU-23 : pas de temps réel — l'écran relit la séance ≈ toutes les 5 s, SEULEMENT au premier
 * plan, tant qu'il a le focus, et (D-HL, JP 07/12) seulement avec du réseau, avec un délai court.
 *
 * <p>Avenant 05 (lot ETU11, JP 23/10) — une leçon en plusieurs séances : en-tête « Leçon 1 · questions
 * 1 à 20 » (D-ETU-38), « S'arrêter après la question : [N] » (D-ETU-40), MODE RATTRAPAGE du même écran
 * (D-ETU-44/45 : séance `TERMINEE`, `catchUpOpen`, pas de copie envoyée — aucune réponse du manuel avant
 * « Envoyer ma copie »).
 *
 * <p>Chantier « hors-ligne total » (JP 07/12, lot OFF-1, contrat 07_12_2026/02 §7.6) — LOCAL D'ABORD :
 * <ul>
 *   <li>RG-HL-30 : premier rendu sans attendre le réseau — résumé de la séance pris dans l'état téléchargé (séance
 *       en cours, séances récentes, rattrapages) ou dans le dernier détail reçu, questions de la plage prises dans le
 *       contenu téléchargé (corrigés masqués comme le ferait le serveur, RG-ETU-12 / RG-HL-36), réponses prises dans la
 *       copie locale (`studyLocal`, mode SESSION ou CATCH_UP) ;</li>
 *   <li>D-HL-10 (JP 07/12, lève D-ETU-11 sur le mobile) : saisie, avis et « Envoyer ma copie » s'écrivent sur le
 *       téléphone puis partent par la file du socle (`studySync`) — `putMyStudyAnswers`, `reviewMyStudyAnswer` et
 *       `submitStudyCatchUp` ne sont plus appelés par le mobile. « Enregistré ✓ » = écho du serveur à jour, sinon
 *       « Enregistré sur le téléphone ». Un refus du serveur n'efface plus rien : il va dans « Non synchronisé » ;</li>
 *   <li>D-HL-09 (JP 07/12) : sans réseau, le membre passe lui-même à la correction (sa copie continue sur l'écran
 *       local `study/local/[clientId]`) ;</li>
 *   <li>§7.5.4 : le pilotage en ligne échoue sur le TRANSPORT → la séance passe sur le téléphone du dirigeant
 *       (`startPilotSession` avec ce `sessionId`), puis l'écran local ; tant qu'elle existe, cet écran y renvoie.
 *       Annuler une séance du serveur reste en ligne seulement (§7.10).</li>
 * </ul>
 */

const POLL_MS = 5000;

/**
 * D-ETU-44/45 (JP 23/10) — l'appelant rattrape cette séance : TERMINEE, `catchUpOpen` du serveur,
 * répondant, et pas de copie déjà envoyée (aucune, ou RATTRAPAGE sans `submittedAt`).
 * D-ETU-47 (JP 23/10, avenant 05 §8) : une copie APP faite des SEULES réponses reportées (D-ETU-41)
 * est rattrapable — le serveur le dit par `catchUpOpen` ; l'app ne refait pas le tri, elle accepte
 * toute copie non PAPIER non envoyée.
 */
function isCatchUpWriting(d: StudySessionDetail | null | undefined): boolean {
  if (!d || d.session.status !== 'TERMINEE' || !d.catchUpOpen || !d.participant) return false;
  const c = d.myCopy;
  return !c || (c.source !== 'PAPIER' && !c.submittedAt);
}

/** Séance connue de l'état téléchargé (RG-HL-30) : en cours, récente, « à confirmer » ou à rattraper. */
function sessionInState(
  state: StudyOfflineState | null,
  sessionId: string,
): { summary: StudySessionSummary; assembly: StudyOfflineAssembly; catchUp: boolean } | null {
  if (!state) return null;
  for (const a of state.assemblies) {
    const known =
      (a.currentSession?.id === sessionId ? a.currentSession : null) ??
      a.recentSessions.find((s) => s.id === sessionId) ??
      a.unconfirmedSessions.find((s) => s.id === sessionId);
    if (known) return { summary: known, assembly: a, catchUp: a.catchUps.some((c) => c.sessionId === sessionId) };
    const c = a.catchUps.find((x) => x.sessionId === sessionId);
    if (c) {
      return {
        assembly: a,
        catchUp: true,
        summary: {
          id: c.sessionId,
          unitId: a.unitId,
          unitName: a.unitName,
          moduleId: c.moduleId,
          moduleCode: c.moduleCode,
          moduleName: c.moduleName,
          moduleLanguage: a.language,
          chapterId: c.chapterId,
          lessonNumber: c.lessonNumber,
          lessonTitle: c.lessonTitle,
          status: 'TERMINEE',
          maxScore: 0,
          openedAt: c.finishedAt,
          correctionAt: c.finishedAt,
          finishedAt: c.finishedAt,
          copyCount: 0,
          firstQuestionNumber: c.firstQuestionNumber,
          lastQuestionNumber: c.lastQuestionNumber,
          questionCount: c.questionCount,
        },
      };
    }
  }
  return null;
}

/** Questions de la plage d'une séance, prises dans la leçon téléchargée. */
function rangeQuestions(lesson: StudyOfflineLesson, s: StudySessionSummary): StudyQuestionView[] {
  const first = orderOfTopNumber(lesson.questions, s.firstQuestionNumber) ?? lesson.questions.find((q) => !q.parentId)?.orderIndex ?? 0;
  const last = s.status === 'REPONSES_OUVERTES' ? null : orderOfTopNumber(lesson.questions, s.lastQuestionNumber);
  return rangeOf(lesson.questions, first, last);
}

const meetingDateOf = (s: StudySessionSummary) => s.meetingDate ?? meetingDay(new Date(s.openedAt));

export default function StudySessionScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const sessionId = typeof id === 'string' ? id : '';
  const { t, language } = useLanguage();
  const pkg = useStudyPackage();
  const local = useStudyLocal();
  const net = useNetworkStatus();
  // D-HL-40 (b) (JP 08/12) : saisie annulée faute de place sur le téléphone → bandeau `errors.saveFailed` (10 s).
  const writeFailed = useStudyWriteFailed();

  const [detail, setDetail] = useState<StudySessionDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showKey, setShowKey] = useState(false);
  // D-ETU-40 (JP 23/10) : sélecteur « S'arrêter après la question » ouvert (dirigeant, ou membre hors ligne).
  const [stopPicker, setStopPicker] = useState<'leader' | 'member' | null>(null);

  const statusRef = useRef<string | null>(null);
  const catchUpRef = useRef(false);
  const refreshingRef = useRef(false);
  const openingCopyRef = useRef<string | null>(null);

  const fromState = useMemo(() => sessionInState(pkg.state, sessionId), [pkg.state, sessionId]);
  // Copie de séance, ou de rattrapage quand l'appelant rattrape cette séance (D-ETU-44 : copies distinctes).
  const wantsCatchUp = (fromState?.catchUp ?? false) || isCatchUpWriting(detail);
  const sessionCopies = local.copies.filter((c) => c.sessionId === sessionId || c.server?.sessionId === sessionId);
  const copy: LocalCopy | undefined =
    sessionCopies.find((c) => (c.mode === 'CATCH_UP') === wantsCatchUp) ?? (wantsCatchUp ? undefined : sessionCopies[0]);
  const pilotLocal = local.pilots.find((p) => p.sessionId === sessionId || p.server?.sessionId === sessionId);

  // §7.5.4 : la séance a continué sur le téléphone du dirigeant — l'écran local fait foi.
  useEffect(() => {
    if (pilotLocal) router.replace({ pathname: '/study/local/[clientId]', params: { clientId: pilotLocal.clientId } });
  }, [pilotLocal]);

  const summary: StudySessionSummary | null = detail?.session ?? fromState?.summary ?? copy?.server?.session ?? null;
  const chapterId = summary?.chapterId ?? null;
  const found = useMemo(() => lessonByChapter(pkg.content, chapterId), [pkg.content, chapterId]);
  const lesson: StudyOfflineLesson | null = found?.lesson ?? copy?.lesson ?? null;
  const assembly = fromState?.assembly ?? null;

  /**
   * Vue de la séance : le détail du serveur s'il a été reçu ; sinon (RG-HL-30) une vue locale de même forme,
   * construite sans réseau. Les corrigés y sont masqués comme le ferait le serveur (RG-ETU-12) : pendant la saisie
   * pour un répondant, et pendant tout rattrapage non envoyé.
   */
  const copyMode = copy?.mode ?? null;
  const hasCopy = !!copy;
  const view: StudySessionDetail | null = useMemo(() => {
    if (detail) return detail;
    if (!summary || !lesson) return null;
    const leader = assembly?.leader ?? false;
    const catchUpOpen = fromState?.catchUp ?? copyMode === 'CATCH_UP';
    const masked = catchUpOpen || (summary.status === 'REPONSES_OUVERTES' && !leader);
    const questions = rangeQuestions(lesson, summary).map((q) =>
      masked ? { ...q, answerKey: null, expectedAnswer: null } : q,
    );
    return {
      session: summary,
      moduleBookTitle: found?.unit.bookTitle ?? null,
      lessonPortion: lesson.portion,
      leader,
      participant: assembly?.participant ?? hasCopy,
      questions,
      myCopy: null,
      pendingReviewCount: null,
      moduleLeaderNotes: leader ? (found?.unit.leaderNotes ?? null) : null,
      lessonLeaderNotes: leader ? lesson.leaderNotes : null,
      memberActions: summary.status === 'TERMINEE' || leader ? lesson.memberActions : null,
      catchUpOpen,
      canPilot: offersEnabled() ? assembly?.canPilot : undefined, // JP 29/12 : paquet gardé d'avant les offres coupées
    };
  }, [detail, summary, lesson, assembly, fromState, copyMode, hasCopy, found]);

  const catchUp = isCatchUpWriting(view) && !copy?.submitRequested;
  const viewStatus = view?.session.status ?? null;
  useEffect(() => {
    if (viewStatus) statusRef.current = viewStatus;
    catchUpRef.current = catchUp;
  }, [viewStatus, catchUp]);

  // La copie locale de l'appelant existe dès que la séance est connue (répondant, saisie ou correction possible).
  useEffect(() => {
    if (!view || !view.participant || copy || pilotLocal) return;
    const s = view.session;
    const writable = s.status !== 'TERMINEE' || isCatchUpWriting(view);
    if (!writable || openingCopyRef.current === s.id) return;
    openingCopyRef.current = s.id;
    void openServerSessionCopy(
      isCatchUpWriting(view) ? 'CATCH_UP' : 'SESSION',
      {
        sessionId: s.id,
        unitId: s.unitId,
        unitName: s.unitName,
        chapterId: s.chapterId,
        moduleName: s.moduleName,
        firstQuestionNumber: s.firstQuestionNumber ?? null,
        meetingDate: meetingDateOf(s),
      },
      detail,
    ).catch(() => {
      openingCopyRef.current = null;
    });
  }, [view, copy, pilotLocal, detail]);

  // §7.6 : la copie suit le statut connu de la séance, et une copie vide est amorcée par celle du serveur.
  useEffect(() => {
    if (!copy || !summary) return;
    if (copy.mode !== 'CATCH_UP') void followServerSession(copy.clientId, summary);
  }, [copy, summary]);
  useEffect(() => {
    if (copy && detail?.myCopy && Object.keys(copy.answers).length === 0) void seedFromServerCopy(copy.clientId, detail);
  }, [copy, detail]);

  /** Relit la séance (≈ 5 s, D-ETU-23) — avec du réseau seulement, délai court (RG-HL-30). */
  const refresh = useCallback(
    async (force = false) => {
      if (!sessionId || refreshingRef.current) return;
      if (!force && statusRef.current === 'TERMINEE') return;
      if (!getNetworkSnapshot().online) {
        setLoading(false);
        return;
      }
      refreshingRef.current = true;
      try {
        const fresh = await getStudySession(sessionId, { timeout: READ_TIMEOUT_MS });
        setDetail(fresh);
        setLoadError(null);
      } catch (e: any) {
        if (isTransportFailure(e)) {
          // Réseau trop lent ou absent : l'écran garde le local, la relecture suivante réessaiera.
        } else if (studyErrorCode(e) === 'RESOURCE_NOT_FOUND' || e?.response?.status === 404) {
          // Annulée par le dirigeant (D-ETU-22). La copie locale reste : son envoi sera refusé
          // STUDY_OFFLINE_SESSION_DELETED et visible dans « Non synchronisé » (§7.6).
          statusRef.current = 'TERMINEE';
          setGone(true);
          setDetail(null);
        } else {
          setLoadError(studyErrorMessage(e, t));
        }
      } finally {
        refreshingRef.current = false;
        setLoading(false);
      }
    },
    [sessionId, t],
  );

  useFocusEffect(
    useCallback(() => {
      void refresh(true);
      // D-ETU-44 (JP 23/10) : pas de relecture pendant un rattrapage (personne d'autre ne fait avancer la séance).
      const tick = () => {
        if (!catchUpRef.current) void refresh();
      };
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') tick();
      }, POLL_MS);
      const sub = AppState.addEventListener('change', (next) => {
        if (next === 'active') tick();
      });
      return () => {
        clearInterval(timer);
        sub.remove();
      };
    }, [refresh]),
  );

  const onAnswer = (q: StudyQuestionView, value: Pick<StudyAnswerValue, 'valueText' | 'valueOptions' | 'done'>) => {
    // RG-ETU-03 : verrouillé côté téléphone — sauf le rattrapage non envoyé (D-ETU-44, JP 23/10).
    if (statusRef.current !== 'REPONSES_OUVERTES' && !catchUpRef.current) return;
    if (!copy) return;
    void setLocalAnswer(copy.clientId, { questionId: q.id, questionNumber: q.number, ...value });
  };

  /** D-HL-10 (JP 07/12) : l'avis s'écrit dans la copie locale, puis part avec elle. */
  const onReview = (q: StudyQuestionView, verdict: StudyVerdict) => {
    if (copy) void setLocalVerdict(copy.clientId, q.id, verdict);
  };

  /**
   * §7.5.4 (JP 07/12) — le pilotage en ligne n'a pas abouti faute de réseau : la séance continue sur le téléphone
   * du dirigeant, avec le même `sessionId`, puis l'écran local.
   */
  const continueOffline = async (kind: 'correction' | 'finish', last: string | null) => {
    if (!view) return;
    const s = view.session;
    const offLesson = lesson ?? (detail ? lessonFromDetail(detail) : null);
    const start = s.firstQuestionNumber ?? offLesson?.topLevelNumbers[0] ?? null;
    if (!offLesson || !start) {
      notify(t('study.tile.title'), t('offline.onlineOnlyHint'));
      return;
    }
    let res: Awaited<ReturnType<typeof startPilotSession>>;
    try {
      res = await startPilotSession({
        unitId: s.unitId,
        lesson: offLesson,
        unit: found?.unit ?? stubStudyUnit(s.moduleName, s),
        meetingDate: meetingDateOf(s),
        startQuestionNumber: start,
        sessionId: s.id,
        openedAt: s.openedAt,
        unitName: s.unitName,
      });
    } catch (e) {
      // D-HL-40 (b) (JP 08/12) : disque plein → rien de créé ; l'écran reste ouvert et le dit.
      notify(t('study.tile.title'), isStudyDiskFull(e) ? t('errors.saveFailed') : t('offline.errors.generic'));
      return;
    }
    if (res === 'ALREADY_TODAY') {
      notify(t('study.tile.title'), t('study.offline.oneSessionPerDay'));
      return;
    }
    if (kind === 'correction') await pilotStartCorrection(res.clientId, last);
    else await pilotFinish(res.clientId);
    router.replace({ pathname: '/study/local/[clientId]', params: { clientId: res.clientId } });
  };

  /** Geste du dirigeant ; en ligne d'abord (délai court), repli sur le téléphone (§7.5.4). */
  const lead = async (kind: 'correction' | 'finish', last: string | null = null) => {
    if (busy) return;
    setBusy(true);
    try {
      if (getNetworkSnapshot().online) {
        try {
          const fresh =
            kind === 'correction'
              ? await startStudyCorrection(sessionId, last, { timeout: DIRECT_WRITE_TIMEOUT_MS })
              : await finishStudySession(sessionId, { timeout: DIRECT_WRITE_TIMEOUT_MS });
          setDetail(fresh);
          // Revue OFF-1 (JP 07/12) : l'accueil Bertoua lit l'état TÉLÉCHARGÉ — le relire tout de suite après un geste
          // en ligne (sinon « Séance en cours » et « Commencer » restent périmés jusqu'à 10 min, RG-HL-34).
          void runSync('manual');
          return;
        } catch (e: any) {
          if (!isTransportFailure(e)) {
            notify(t('study.tile.title'), studyErrorMessage(e, t));
            if (studyErrorCode(e) === 'STUDY_INVALID_TRANSITION') void refresh(true);
            return;
          }
        }
      }
      await continueOffline(kind, last);
    } finally {
      setBusy(false);
    }
  };

  const onConfirmCorrection = (lastQuestionNumber: string | null) => {
    const who = stopPicker;
    setStopPicker(null);
    if (who === 'member') {
      // D-HL-09 (JP 07/12) : sans réseau, le membre fixe lui-même la fin ; sa copie continue sur l'écran local.
      if (!copy) return;
      void startLocalCorrection(copy.clientId, lastQuestionNumber).then(() =>
        router.push({ pathname: '/study/local/[clientId]', params: { clientId: copy.clientId } }),
      );
      return;
    }
    void lead('correction', lastQuestionNumber);
  };

  const onMemberCorrection = async () => {
    const ok = await confirmDialog(
      t('study.offline.memberStartCorrection'),
      t('study.offline.memberStartCorrectionConfirm'),
      t('study.offline.memberStartCorrection'),
    );
    if (ok) setStopPicker('member');
  };

  /**
   * D-ETU-44 (JP 23/10) — « Envoyer ma copie ». D-HL-10 (JP 07/12) : la demande s'écrit sur le téléphone et part
   * avec les réponses à la prochaine synchronisation (jamais perdue hors ligne).
   */
  const onSubmitCatchUp = async (done: number, total: number) => {
    if (busy || !copy) return;
    const ok = await confirmDialog(
      t('study.session.catchUpSubmitTitle'),
      t('study.session.catchUpSubmitConfirm', { done, total }),
      t('study.session.catchUpSubmit'),
    );
    if (!ok) return;
    await requestCatchUpSubmit(copy.clientId);
    notify(t('study.tile.title'), net.online ? t('study.session.catchUpSent') : t('study.offline.waiting'));
  };

  const onFinish = async () => {
    const left = view?.pendingReviewCount ?? 0;
    const ok = await confirmDialog(
      t('study.leader.finish'),
      left > 0 ? t('study.leader.finishConfirmLeft', { count: left }) : t('study.leader.finishConfirm'),
      t('study.leader.finish'),
    );
    if (ok) void lead('finish');
  };

  /** §7.10 : annuler une séance du serveur reste en ligne seulement. */
  const onCancel = async () => {
    if (!getNetworkSnapshot().online) {
      notify(t('offline.onlineOnly'), t('offline.onlineOnlyHint'));
      return;
    }
    const ok = await confirmDialog(t('study.leader.cancelTitle'), t('study.leader.cancelConfirm'), t('study.leader.cancel'), true);
    if (!ok || busy) return;
    setBusy(true);
    try {
      await cancelStudySession(sessionId);
      if (copy) await discardLocalCopy(copy.clientId);
      void runSync('manual'); // revue OFF-1 : l'état téléchargé ne doit plus montrer la séance annulée
      notify(t('study.tile.title'), t('study.leader.cancelled'));
      goBack();
    } catch (e: any) {
      notify(t('study.tile.title'), isTransportFailure(e) ? t('offline.onlineOnlyHint') : studyErrorMessage(e, t));
      if (studyErrorCode(e) === 'STUDY_SESSION_NOT_CANCELLABLE') void refresh(true);
    } finally {
      setBusy(false);
    }
  };

  const questions = useMemo(() => view?.questions ?? [], [view]);

  // Copie du serveur, recouverte par la copie locale (la saisie la plus récente gagne). Un avis posé sur le
  // téléphone et pas encore accusé montre ses points calculés localement (RG-ETU-07, D-HL-03).
  const answers = useMemo(() => {
    const map: Record<string, StudyAnswerValue | undefined> = {};
    for (const a of view?.myCopy?.answers ?? []) map[a.questionId] = a;
    if (copy) {
      const byId = new Map(questions.map((q) => [q.id, q]));
      for (const a of Object.values(copy.answers)) {
        const server = map[a.questionId];
        if (!isAnsweredValue(a)) {
          map[a.questionId] = { valueText: null, valueOptions: null, done: false };
          continue;
        }
        const next: StudyAnswerValue = { ...server, valueText: a.valueText, valueOptions: a.valueOptions, done: !!a.done };
        const q = byId.get(a.questionId);
        if (a.verdict && a.verdict !== server?.verdict && q) {
          const pts = answerPoints(q, a);
          next.verdict = a.verdict;
          next.points = pts == null ? null : centsToPoints(pts);
          next.adjusted = false;
        }
        map[a.questionId] = next;
      }
    }
    return map;
  }, [view?.myCopy, copy, questions]);

  const answerable = questions.filter(isAnswerable);
  const answeredCount = answerable.filter((q) => isStudyAnswered(q, answers[q.id])).length;
  const writtenLeft = questions.filter((q) => {
    const a = answers[q.id];
    return q.type === 'OUVERTE' && isStudyAnswered(q, a) && !a?.verdict && !a?.adjusted;
  }).length;
  const hasAnything = answeredCount > 0;
  const hasLocalAnswers = !!copy && Object.keys(copy.answers).length > 0;
  const saveLabel = hasLocalAnswers
    ? isLocalSynced(copy) ? t('study.session.save.saved') : t('study.offline.savedLocally')
    : null;

  const header = (
    <View style={styles.headerRow}>
      <Pressable onPress={() => goBack()} hitSlop={10} accessibilityLabel={t('common.back')}>
        <Ionicons name="chevron-back" size={22} color={colors.ink2} />
      </Pressable>
    </View>
  );

  if (!view || gone) {
    return (
      <ScreenShell withTabBar={false}>
        {header}
        <Text style={styles.kicker}>{t('study.tile.title')}</Text>
        {gone ? (
          <Card variant="paper2" style={styles.empty}>
            <Ionicons name="close-circle-outline" size={26} color={colors.ink3} />
            <Text style={styles.emptyText}>{t('study.session.gone')}</Text>
          </Card>
        ) : loading && net.online ? (
          // Premier essai réseau seulement, borné par READ_TIMEOUT_MS (RG-HL-30) : jamais de spinner sans fin.
          <View style={styles.loadingBox}>
            <ActivityIndicator color={colors.moss} />
          </View>
        ) : (
          <ErrorBanner
            message={loadError ?? t('study.session.offline')}
            onRetry={() => {
              setLoading(true);
              void refresh(true);
            }}
          />
        )}
      </ScreenShell>
    );
  }

  const s = view.session;
  const lessonTitle = s.lessonTitle
    ? t('study.lessonTitled', { number: s.lessonNumber, title: s.lessonTitle })
    : t('study.lesson', { number: s.lessonNumber });
  const myCopy = view.myCopy;
  // D-ETU-38 (JP 23/10) : « Leçon 1 · questions 1 à 20 ».
  const range = studyRangeOf(s, questions);
  // D-ETU-44 (JP 23/10) : copie de rattrapage envoyée, réponses écrites en attente de l'avis du dirigeant.
  const catchUpAwaitingReview = !!myCopy?.submittedAt && writtenLeft > 0;
  // D-HL-09 (JP 07/12) : le membre est passé lui-même à la correction (sans réseau) — sa copie continue en local.
  const localAhead = !!copy && !view.leader && s.status === 'REPONSES_OUVERTES' && copy.phase !== 'ANSWERING';
  const catchUpWaiting = !!copy?.submitRequested && isCatchUpWriting(view);
  // D-HL-03 (JP 07/12) : séance terminée sans copie reçue du serveur — note provisoire de la copie locale.
  const provisional =
    s.status === 'TERMINEE' && !myCopy && copy?.lesson && hasLocalAnswers
      ? provisionalScore(
          copy.lesson.questions,
          {
            first:
              orderOfTopNumber(copy.lesson.questions, copy.firstQuestionNumber) ??
              copy.lesson.questions.find((q) => !q.parentId)?.orderIndex ??
              0,
            last: orderOfTopNumber(copy.lesson.questions, copy.lastQuestionNumber ?? s.lastQuestionNumber ?? null),
          },
          copy.answers,
        )
      : null;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
      <ScreenShell withTabBar={false}>
        {header}
        <Text style={styles.kicker}>{[s.moduleCode, s.moduleName].filter(Boolean).join(' · ')}</Text>
        <Text style={styles.title}>{lessonTitle}</Text>
        {!!view.lessonPortion && <Text style={styles.subtitle}>{view.lessonPortion}</Text>}
        {!!range && (
          <Text style={styles.range}>
            {[t('study.lesson', { number: s.lessonNumber }), t('study.range', range)].join(' · ')}
          </Text>
        )}
        <View style={styles.metaRow}>
          <StatusPill status={s.status} />
          <Text style={styles.meta} numberOfLines={1}>
            {s.unitName}
          </Text>
        </View>

        {/* D-HIS-01 (JP 30/11) : séance saisie dans l'historique (TERMINEE, notes seules, aucun
            rattrapage — RG-HIS-12) ; les copies papier se gèrent depuis les résultats (D-HIS-08 / 09). */}
        {(s.historical ?? false) && (
          <View style={styles.offline}>
            <Ionicons name="time-outline" size={16} color={colors.moss} />
            <Text style={styles.offlineText}>{t('study.historicalBanner')}</Text>
          </View>
        )}
        {!net.online && (
          <View style={styles.offline}>
            <Ionicons name="cloud-offline-outline" size={16} color={colors.earthDeep} />
            <Text style={styles.offlineText}>
              {hasLocalAnswers && !isLocalSynced(copy) ? t('study.session.offlinePending') : t('study.session.offline')}
            </Text>
          </View>
        )}
        {!!loadError && <ErrorBanner message={loadError} onRetry={() => void refresh(true)} />}
        {writeFailed ? <ErrorBanner message={t('errors.saveFailed')} /> : null}
        {(copy?.server?.ignoredQuestionIds.length ?? 0) > 0 && (
          <ErrorBanner message={t('study.session.ignored', { count: copy!.server!.ignoredQuestionIds.length })} />
        )}

        {view.leader && (
          <LeaderPanel
            detail={view}
            busy={busy}
            showKey={showKey}
            onToggleKey={() => setShowKey((v) => !v)}
            onToCorrection={() => setStopPicker('leader')}
            onCancel={onCancel}
            onFinish={onFinish}
          />
        )}
        {!!stopPicker && (
          <StopAfterSheet
            questions={questions}
            hint={stopPicker === 'member' ? t('study.offline.stopAfter') : undefined}
            onClose={() => setStopPicker(null)}
            onConfirm={onConfirmCorrection}
          />
        )}

        {s.status === 'REPONSES_OUVERTES' && localAhead && copy && (
          <Card variant="tinted" style={styles.notice}>
            <Ionicons name="swap-horizontal" size={20} color={colors.moss} />
            <View style={{ flex: 1 }}>
              <Text style={styles.noticeText}>{t('study.offline.answersFrozen')}</Text>
              <Text
                style={styles.link}
                onPress={() => router.push({ pathname: '/study/local/[clientId]', params: { clientId: copy.clientId } })}
              >
                {t('study.home.correct')}
              </Text>
            </View>
          </Card>
        )}

        {s.status === 'REPONSES_OUVERTES' && !localAhead && (
          <>
            {view.participant ? (
              <View style={styles.counter}>
                <Text style={styles.counterText}>
                  {t('study.session.answered', { done: answeredCount, total: answerable.length })}
                </Text>
                {!!saveLabel && (
                  <Text style={styles.counterText}>
                    {' · '}
                    {saveLabel}
                  </Text>
                )}
              </View>
            ) : (
              <Text style={styles.hint}>{t('study.session.readerHint')}</Text>
            )}
            <StudyQuestionList
              questions={questions}
              answers={answers}
              mode="answer"
              showKey={view.leader && showKey}
              disabled={!view.participant || !copy}
              onAnswer={onAnswer}
            />
            {/* D-HL-09 (JP 07/12) : sans réseau, le membre suit l'annonce de son dirigeant et passe lui-même à la correction. */}
            {view.participant && !view.leader && !net.online && copy?.phase === 'ANSWERING' && (
              <Button
                label={t('study.offline.memberStartCorrection')}
                onPress={() => void onMemberCorrection()}
                fullWidth
                height={50}
                style={{ marginTop: 18 }}
                iconLeft={<Ionicons name="swap-horizontal" size={18} color={colors.white} />}
              />
            )}
          </>
        )}

        {s.status === 'CORRECTION' && (
          <>
            {view.participant && hasAnything ? (
              <>
                <Card variant="tinted" style={styles.notice}>
                  <Ionicons name="swap-horizontal" size={20} color={colors.moss} />
                  <Text style={styles.noticeText}>{t('study.session.correctionHint')}</Text>
                </Card>
                <Text style={styles.written}>
                  {writtenLeft > 0
                    ? t('study.session.writtenLeft', { count: writtenLeft })
                    : t('study.session.writtenDone')}
                </Text>
                <StudyQuestionList questions={questions} answers={answers} mode="review" maskPersonal onReview={onReview} />
              </>
            ) : (
              <Card variant="paper2" style={styles.empty}>
                <Ionicons name="hourglass-outline" size={26} color={colors.ink3} />
                <Text style={styles.emptyText}>
                  {view.participant ? t('study.session.noAnswerCorrection') : t('study.session.readerHint')}
                </Text>
              </Card>
            )}
          </>
        )}

        {catchUp && (
          <>
            {/* D-ETU-44 (JP 23/10) : rattrapage — ni corrections ni réponses du manuel avant l'envoi. */}
            <Card variant="tinted" style={styles.notice}>
              <Ionicons name="home-outline" size={20} color={colors.moss} />
              <Text style={styles.noticeText}>{t('study.session.catchUpHint')}</Text>
            </Card>
            <View style={styles.counter}>
              <Text style={styles.counterText}>
                {t('study.session.answered', { done: answeredCount, total: answerable.length })}
              </Text>
              {!!saveLabel && (
                <Text style={styles.counterText}>
                  {' · '}
                  {saveLabel}
                </Text>
              )}
            </View>
            <StudyQuestionList questions={questions} answers={answers} mode="answer" disabled={!copy} onAnswer={onAnswer} />
            <Button
              label={t('study.session.catchUpSubmit')}
              onPress={() => void onSubmitCatchUp(answeredCount, answerable.length)}
              loading={busy}
              disabled={!hasAnything || !copy}
              fullWidth
              height={50}
              style={{ marginTop: 18 }}
              iconLeft={<Ionicons name="paper-plane-outline" size={18} color={colors.white} />}
            />
          </>
        )}

        {catchUpWaiting && (
          <Card variant="paper2" style={styles.empty}>
            <Ionicons name="cloud-upload-outline" size={26} color={colors.ink3} />
            <Text style={styles.emptyText}>{t('study.offline.waiting')}</Text>
          </Card>
        )}

        {s.status === 'TERMINEE' && !catchUp && !catchUpWaiting && (
          <>
            {view.participant && (
              <Card style={styles.scoreCard}>
                <Label style={{ color: colors.mossSoft }}>{t('study.session.myScore')}</Label>
                {myCopy ? (
                  <Text style={styles.scoreBig}>
                    {t('study.score', { score: fmtPoints(myCopy.score, language), max: fmtPoints(myCopy.maxScore, language) })}
                  </Text>
                ) : provisional ? (
                  <>
                    <Text style={styles.scoreMid}>
                      {t('study.offline.provisional', {
                        score: fmtPoints(centsToPoints(provisional.score), language),
                        max: fmtPoints(centsToPoints(provisional.maxScore), language),
                      })}
                    </Text>
                    <Text style={styles.leaderHint}>{t('study.offline.provisionalHint')}</Text>
                  </>
                ) : (
                  <Text style={styles.scoreEmpty}>{t('study.session.noCopy')}</Text>
                )}
                {catchUpAwaitingReview && (
                  <Text style={styles.leaderHint}>{t('study.session.catchUpAwaitingReview')}</Text>
                )}
                <Button
                  label={t('study.home.myProgress')}
                  variant="ghost"
                  height={44}
                  style={{ marginTop: 14 }}
                  onPress={() => router.push({ pathname: '/study/progress', params: { mine: '1' } })}
                />
              </Card>
            )}
            {/* D-ETU-36 (JP 23/10) : actions des membres, montrées à tous une fois la séance terminée. */}
            {(view.memberActions ?? []).some((a) => a && a.trim()) && (
              <Card variant="tinted" style={styles.actionsCard}>
                <StudyMemberActions actions={view.memberActions} />
              </Card>
            )}
            {(myCopy || provisional) && (
              <View style={{ marginTop: 16 }}>
                <StudyQuestionList questions={questions} answers={answers} mode="read" maskPersonal />
              </View>
            )}
          </>
        )}
      </ScreenShell>
    </KeyboardAvoidingView>
  );
}

/**
 * D-ETU-40 (JP 23/10) — « S'arrêter après la question : [N] » : questions de premier niveau de la
 * plage (une sous-question suit son parent, D-ETU-38), défaut = la dernière ; *Passer à la
 * correction* confirme. La dernière choisie → corps omis (« absent = dernière de la leçon »).
 */
function StopAfterSheet({
  questions,
  hint,
  onClose,
  onConfirm,
}: {
  questions: StudyQuestionView[];
  /** D-HL-09 (JP 07/12) : libellé du membre hors ligne (« Jusqu'à quelle question la séance est-elle allée ? »). */
  hint?: string;
  onClose: () => void;
  onConfirm: (lastQuestionNumber: string | null) => void;
}) {
  const { t } = useLanguage();
  const top = topLevelOf(questions);
  const last = top[top.length - 1]?.number ?? null;
  const [pick, setPick] = useState<string | null>(last);
  const cut = !!pick && pick !== last;
  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.modalCard}>
          <Text style={styles.modalTitle}>{t('study.leader.toCorrection')}</Text>
          <Text style={styles.modalHint}>{hint ?? t('study.leader.stopAfter')}</Text>
          <ScrollView style={styles.modalScroll} contentContainerStyle={styles.stopList}>
            {top.map((q) => {
              const selected = q.number === pick;
              return (
                <Pressable
                  key={q.id}
                  onPress={() => setPick(q.number)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  style={({ pressed }) => [styles.stopRow, selected && styles.stopRowOn, { opacity: pressed ? 0.85 : 1 }]}
                >
                  <Ionicons
                    name={selected ? 'radio-button-on' : 'radio-button-off'}
                    size={18}
                    color={selected ? colors.moss : colors.ink3}
                  />
                  <Text style={styles.stopNumber}>{t('study.question.number', { number: q.number })}</Text>
                  <Text style={styles.stopStatement} numberOfLines={1}>
                    {q.statement}
                  </Text>
                  {q.number === last && <Text style={styles.stopLast}>{t('study.leader.stopLast')}</Text>}
                </Pressable>
              );
            })}
          </ScrollView>
          <Text style={styles.modalFoot}>
            {cut
              ? t('study.leader.stopAfterCut', { number: pick })
              : t('study.leader.toCorrectionConfirm')}
          </Text>
          <Button
            label={t('study.leader.toCorrection')}
            onPress={() => onConfirm(cut ? pick : null)}
            disabled={!pick}
            fullWidth
            height={48}
            style={{ marginTop: 14 }}
          />
          <Button label={t('common.cancel')} variant="ghost" onPress={onClose} fullWidth height={44} style={{ marginTop: 8 }} />
        </View>
      </View>
    </Modal>
  );
}

function StatusPill({ status }: { status: StudySessionDetail['session']['status'] }) {
  const { t } = useLanguage();
  const tone = status === 'TERMINEE' ? colors.ink3 : status === 'CORRECTION' ? colors.earthDeep : colors.moss;
  return (
    <Text style={[styles.pill, { color: tone, borderColor: tone }]}>{t(`study.status.${status}`)}</Text>
  );
}

/** D-ETU-07 — pilotage, réservé aux DIRIGEANT_UNITE de l'assemblée (`leader` du serveur). */
function LeaderPanel({
  detail,
  busy,
  showKey,
  onToggleKey,
  onToCorrection,
  onCancel,
  onFinish,
}: {
  detail: StudySessionDetail;
  busy: boolean;
  showKey: boolean;
  onToggleKey: () => void;
  onToCorrection: () => void;
  onCancel: () => void;
  onFinish: () => void;
}) {
  const { t } = useLanguage();
  const [notesOpen, setNotesOpen] = useState(false);
  const s = detail.session;
  const left = detail.pendingReviewCount ?? 0;
  // D-ETU-35/36 (JP 23/10) : à TERMINEE, les actions des membres ont leur propre bloc (pour tous).
  const panelActions = s.status === 'TERMINEE' ? null : detail.memberActions;
  const hasNotes =
    !!detail.moduleLeaderNotes?.trim() ||
    !!detail.lessonLeaderNotes?.trim() ||
    (panelActions ?? []).some((a) => a && a.trim());
  const openResults = () => router.push({ pathname: '/study/results/[id]', params: { id: s.id } });
  // RG-ETU-08 / D-ETU-09 (JP 21/10) : en CORRECTION, le téléphone du dirigeant (répondant lui aussi,
  // D-ETU-06) est entre les mains d'un voisin — pas de lien vers les copies des autres (réponses
  // personnelles, ajustement des points). Le panneau ne garde que les avis restants et *Terminer*
  // (plan §6.3) ; les résultats restent accessibles avant (REPONSES_OUVERTES) et après (TERMINEE).
  const resultsOpen = s.status !== 'CORRECTION';
  return (
    <Card style={styles.leaderCard}>
      <View style={styles.leaderHead}>
        <Label style={{ color: colors.mossSoft }}>{t('study.leader.panel')}</Label>
        {resultsOpen && (
          <Pressable onPress={openResults} hitSlop={8}>
            <Text style={styles.link}>{t('study.leader.results')}</Text>
          </Pressable>
        )}
      </View>

      {s.status === 'REPONSES_OUVERTES' && (
        <>
          {/* RG-ETU-14b : le nombre de répondants est réservé au dirigeant (`copyCount`). */}
          <Text style={styles.leaderStat}>{t('study.leader.respondents', { count: s.copyCount })}</Text>
          <Pressable onPress={onToggleKey} hitSlop={6} style={styles.toggle}>
            <Ionicons name={showKey ? 'eye-off-outline' : 'eye-outline'} size={16} color={colors.moss} />
            <Text style={styles.link}>{showKey ? t('study.leader.hideKey') : t('study.leader.showKey')}</Text>
          </Pressable>
          <Button label={t('study.leader.toCorrection')} onPress={onToCorrection} loading={busy} fullWidth height={48} style={{ marginTop: 12 }} />
          <Button label={t('study.leader.cancel')} variant="danger" onPress={onCancel} disabled={busy} fullWidth height={44} style={{ marginTop: 8 }} />
        </>
      )}

      {s.status === 'CORRECTION' && (
        <>
          <Text style={styles.leaderStat}>
            {left > 0 ? t('study.leader.reviewsLeft', { count: left }) : t('study.leader.reviewsDone')}
          </Text>
          <Text style={styles.leaderHint}>{t('study.leader.respondents', { count: s.copyCount })}</Text>
          <Button label={t('study.leader.finish')} onPress={onFinish} loading={busy} fullWidth height={48} style={{ marginTop: 12 }} />
        </>
      )}

      {s.status === 'TERMINEE' && (
        <Text style={styles.leaderStat}>{t('study.leader.finished', { count: s.copyCount })}</Text>
      )}

      {/* D-ETU-35 (JP 23/10) : « Notes du dirigeant », repliées par défaut (texte brut, D-ETU-37). */}
      {hasNotes && (
        <View style={styles.notes}>
          <Pressable
            onPress={() => setNotesOpen((v) => !v)}
            hitSlop={6}
            style={styles.toggle}
            accessibilityRole="button"
            accessibilityState={{ expanded: notesOpen }}
          >
            <Ionicons name={notesOpen ? 'chevron-up' : 'chevron-down'} size={16} color={colors.moss} />
            <Text style={styles.link}>{t('study.leader.notes')}</Text>
          </Pressable>
          {notesOpen && (
            <View style={styles.notesBody}>
              <StudyNotesText title={t('study.briefing.unitNotes')} text={detail.moduleLeaderNotes} />
              <StudyNotesText title={t('study.briefing.lessonNotes')} text={detail.lessonLeaderNotes} />
              <StudyMemberActions title={t('study.briefing.memberActions')} actions={panelActions} />
            </View>
          )}
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center' },
  kicker: {
    marginTop: 10,
    fontFamily: fonts.mono,
    fontSize: 11,
    color: colors.clay,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },
  title: { fontFamily: fonts.serif, fontSize: 26, color: colors.ink, letterSpacing: -0.4, marginTop: 4 },
  subtitle: { fontFamily: fonts.serif, fontStyle: 'italic', fontSize: 15, color: colors.ink2, marginTop: 4 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10, marginBottom: 6 },
  meta: { flex: 1, fontFamily: fonts.sans, fontSize: 13, color: colors.ink3 },
  pill: {
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 99,
    borderWidth: 1,
    overflow: 'hidden',
  },
  loadingBox: { marginTop: 40, alignItems: 'center' },
  empty: { marginTop: 20, paddingHorizontal: 20, paddingVertical: 24, alignItems: 'center', gap: 10 },
  emptyText: { fontFamily: fonts.sans, fontSize: 13.5, color: colors.ink2, lineHeight: 20, textAlign: 'center' },
  offline: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radii.sm,
    backgroundColor: colors.earth + '1A',
  },
  offlineText: { flex: 1, fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink2 },
  counter: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 14, marginBottom: 10 },
  counterText: { fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.moss },
  written: { marginTop: 14, marginBottom: 10, fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.moss },
  hint: { marginTop: 14, marginBottom: 10, fontFamily: fonts.sans, fontSize: 13, color: colors.ink3 },
  notice: { marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  noticeText: { flex: 1, fontFamily: fonts.sans, fontSize: 13, lineHeight: 19, color: colors.ink2 },
  leaderCard: { marginTop: 14, paddingHorizontal: 16, paddingVertical: 14 },
  leaderHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  leaderStat: { marginTop: 8, fontFamily: fonts.serif, fontSize: 18, color: colors.ink },
  leaderHint: { marginTop: 2, fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3 },
  notes: { marginTop: 12, borderTopWidth: 1, borderTopColor: colors.hair, paddingTop: 4 },
  notesBody: { marginTop: 10, gap: 14 },
  actionsCard: { marginTop: 16, paddingHorizontal: 16, paddingVertical: 14 },
  toggle: { marginTop: 8, flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  link: { fontFamily: fonts.sans, fontSize: 13.5, fontWeight: '600', color: colors.moss },
  scoreCard: { marginTop: 16, paddingHorizontal: 20, paddingVertical: 20, alignItems: 'flex-start' },
  scoreBig: { marginTop: 6, fontFamily: fonts.serif, fontSize: 44, color: colors.moss, letterSpacing: -0.6 },
  scoreMid: { marginTop: 6, fontFamily: fonts.serif, fontSize: 24, color: colors.moss, letterSpacing: -0.3 },
  scoreEmpty: { marginTop: 8, fontFamily: fonts.serif, fontStyle: 'italic', fontSize: 16, color: colors.ink3 },
  range: { marginTop: 6, fontFamily: fonts.mono, fontSize: 12, color: colors.moss, letterSpacing: 0.4 },
  backdrop: { flex: 1, backgroundColor: colors.mossDeep + 'B3', justifyContent: 'center', paddingHorizontal: 20, paddingVertical: 48 },
  modalCard: {
    maxHeight: '100%',
    backgroundColor: colors.paper,
    borderRadius: radii.lg,
    paddingHorizontal: 20,
    paddingTop: 22,
    paddingBottom: 18,
    borderWidth: 1,
    borderColor: colors.hair,
  },
  modalTitle: { fontFamily: fonts.serif, fontSize: 22, color: colors.ink, letterSpacing: -0.3 },
  modalHint: { marginTop: 4, marginBottom: 12, fontFamily: fonts.sans, fontSize: 13, color: colors.ink2, lineHeight: 19 },
  modalScroll: { flexGrow: 0, flexShrink: 1 },
  modalFoot: { marginTop: 14, fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, lineHeight: 18 },
  stopList: { gap: 6, paddingBottom: 4 },
  stopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.hair,
    backgroundColor: colors.paper2,
  },
  stopRowOn: { borderColor: colors.moss, backgroundColor: colors.mossTint },
  stopNumber: { fontFamily: fonts.mono, fontSize: 12.5, color: colors.clay },
  stopStatement: { flex: 1, fontFamily: fonts.sans, fontSize: 13, color: colors.ink2 },
  stopLast: { fontFamily: fonts.sans, fontSize: 11.5, fontWeight: '600', color: colors.moss },
});
