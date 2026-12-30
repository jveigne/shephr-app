import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable, KeyboardAvoidingView, Platform, Modal, ScrollView } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Label from '@/components/Label';
import Button from '@/components/Button';
import Field from '@/components/Field';
import ErrorBanner from '@/components/ErrorBanner';
import StudyQuestionList, {
  isAnswerable,
  isStudyAnswered,
  StudyNotesText,
  type StudyAnswerValue,
} from '@/components/StudyQuestionList';
import { colors, fonts, radii } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import type { StudyQuestionView, StudyVerdict } from '@/services/assemblyApi';
import { stateAssembly, useStudyPackage, type StudyOfflineLesson } from '@/services/offline/studyPackage';
import {
  cancelPilotSession,
  closeLocalCopy,
  getStudyLocal,
  isLocalSynced,
  isStudyDiskFull,
  officialServerScore,
  pilotCopy,
  pilotFinish,
  pilotStartCorrection,
  setLocalAnswer,
  setLocalVerdict,
  setPaperCopy,
  startLocalCorrection,
  useStudyLocal,
  useStudyWriteFailed,
  type LocalCopy,
  type LocalPilotSession,
  type LocalRejection,
  type LocalServerEcho,
} from '@/services/offline/studyLocal';
import {
  answerPoints,
  centsToPoints,
  orderOfTopNumber,
  provisionalScore,
  rangeOf,
} from '@/utils/studyScoring';
import { offlineFailureReason } from '@/utils/offlineErrors';
import { fmtPoints } from '@/utils/format';
import { fmtIsoDay } from '@/utils/meetingReport';
import { confirmDialog, notify } from '@/utils/dialogs';
import { goBack } from '@/utils/navigation';

/**
 * D-HL-01 / D-HL-08 / D-HL-09 (JP 07/12, chantier « hors-ligne total », lot OFF-1, contrat 07_12_2026/02 §7.4 et
 * §7.5.3) — SÉANCE NÉE SUR LE TÉLÉPHONE, entièrement locale (aucun appel réseau sur cet écran) :
 * <ul>
 *   <li>copie d'un MEMBRE (leçon choisie sans réseau, D-HL-01) : saisie, puis « Passer à la correction » quand le
 *       dirigeant l'annonce (D-HL-09 : le membre fixe lui-même la fin de la séance), avis sur ses réponses
 *       écrites, NOTE PROVISOIRE (D-HL-03, calculée par `utils/studyScoring`, remplacée par la note du serveur après
 *       la synchronisation — RG-HL-38), lecture complète une fois terminée ;</li>
 *   <li>séance du PILOTE (D-HL-08) : panneau de pilotage (correction, fin, annulation tant que rien n'est parti),
 *       sa propre copie (corrigés visibles à toutes les phases, D-ETU-07) et les COPIES PAPIER (D-ETU-48), envoyées
 *       avec la séance.</li>
 * </ul>
 * Confidentialité inchangée : une `PERSONNELLE` reste masquée pendant la correction (RG-ETU-08, échange des
 * téléphones) et les corrigés ne s'affichent pas au membre pendant la saisie (RG-HL-36, malgré D-HL-02) ; un membre
 * ne voit que SA note.
 */
export default function StudyLocalScreen() {
  const { clientId } = useLocalSearchParams<{ clientId: string }>();
  const id = typeof clientId === 'string' ? clientId : '';
  const { t } = useLanguage();
  const local = useStudyLocal();
  // D-HL-40 (b) (JP 08/12) : saisie annulée faute de place sur le téléphone → bandeau `errors.saveFailed` (10 s).
  const writeFailed = useStudyWriteFailed();
  const pilot = local.pilots.find((p) => p.clientId === id) ?? null;
  const copy = pilot ? (pilotCopy(pilot) ?? null) : (local.copies.find((c) => c.clientId === id) ?? null);

  const header = (
    <View style={styles.headerRow}>
      <Pressable onPress={() => goBack()} hitSlop={10} accessibilityLabel={t('common.back')}>
        <Ionicons name="chevron-back" size={22} color={colors.ink2} />
      </Pressable>
    </View>
  );

  const lesson = pilot?.lesson ?? copy?.lesson ?? null;
  if ((!pilot && !copy) || !lesson) {
    return (
      <ScreenShell withTabBar={false}>
        {header}
        <Text style={styles.kicker}>{t('study.tile.title')}</Text>
        <Card variant="paper2" style={styles.empty}>
          <Ionicons name="phone-portrait-outline" size={26} color={colors.ink3} />
          <Text style={styles.emptyText}>{t('study.offline.notFound')}</Text>
        </Card>
      </ScreenShell>
    );
  }
  const labels = (pilot ?? copy)!.labels;
  const meetingDate = pilot?.meetingDate ?? copy?.meetingDate ?? null;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
      <ScreenShell withTabBar={false}>
        {header}
        <Text style={styles.kicker}>{[labels.unitName, labels.moduleName].filter(Boolean).join(' · ')}</Text>
        <Text style={styles.title}>
          {labels.lessonTitle
            ? t('study.lessonTitled', { number: labels.lessonNumber, title: labels.lessonTitle })
            : t('study.lesson', { number: labels.lessonNumber })}
        </Text>
        {!!lesson.portion && <Text style={styles.subtitle}>{lesson.portion}</Text>}
        <View style={styles.metaRow}>
          <Text style={styles.offlinePill}>{t('study.offline.offlineBadge')}</Text>
          {!!meetingDate && (
            <Text style={styles.meta} numberOfLines={1}>
              {t('study.offline.meetingDate', { date: fmtIsoDay(meetingDate, t) })}
            </Text>
          )}
        </View>
        {writeFailed ? <ErrorBanner message={t('errors.saveFailed')} /> : null}

        {pilot ? (
          <>
            <SyncLine item={pilot} queued />
            <PilotPanel pilot={pilot} />
            {copy && (
              <>
                <Label style={styles.blockLabel}>{t('study.offline.mySessionTitle')}</Label>
                <SyncLine item={copy} queued={Object.keys(copy.answers).length > 0} />
                <CopyView copy={copy} lesson={lesson} pilotView />
              </>
            )}
            {!!pilot.correctionAt && <PaperCopies pilot={pilot} />}
          </>
        ) : (
          copy && (
            <>
              <SyncLine item={copy} queued={Object.keys(copy.answers).length > 0} />
              <CopyView copy={copy} lesson={lesson} pilotView={false} />
            </>
          )
        )}
      </ScreenShell>
    </KeyboardAvoidingView>
  );
}

/** État de synchronisation d'un objet local (§7.4 : en attente, synchronisé, ou refus avec sa raison). */
function SyncLine({
  item,
  queued,
}: {
  item: { server: LocalServerEcho | null; changedAt: string; rejected: LocalRejection | null };
  queued: boolean;
}) {
  const { t } = useLanguage();
  if (item.rejected) {
    const reason = offlineFailureReason({ status: 200, ...item.rejected }, t, 'answers' in item ? 'study.copy' : 'study.pilot');
    return (
      <View style={[styles.syncRow, styles.syncRejected]}>
        <Ionicons name="alert-circle-outline" size={16} color={colors.clay} />
        <Text style={[styles.syncText, { color: colors.clay }]}>{t('study.offline.rejected', { reason })}</Text>
      </View>
    );
  }
  if (!queued && !item.server) return null;
  const synced = isLocalSynced(item);
  return (
    <View style={styles.syncRow}>
      <Ionicons name={synced ? 'cloud-done-outline' : 'cloud-upload-outline'} size={16} color={synced ? colors.moss : colors.earthDeep} />
      <Text style={styles.syncText}>{synced ? t('study.offline.synced') : t('study.offline.waiting')}</Text>
    </View>
  );
}

/** Rangs [premier, dernier] d'une plage de numéros (null = début / fin de la leçon). */
function rangeOrders(lesson: StudyOfflineLesson, first: string | null, last: string | null) {
  const firstOrder = orderOfTopNumber(lesson.questions, first) ?? lesson.questions.find((q) => !q.parentId)?.orderIndex ?? 0;
  const lastOrder = last ? orderOfTopNumber(lesson.questions, last) : null;
  return { first: firstOrder, last: lastOrder };
}

/** RG-HL-36 (JP 07/12) : pendant la saisie, un membre ne reçoit pas les corrigés à l'écran (D-HL-02 vaut pour le paquet). */
function withoutKeys(questions: StudyQuestionView[]): StudyQuestionView[] {
  return questions.map((q) => ({ ...q, answerKey: null, expectedAnswer: null }));
}

/**
 * D-HL-03 / RG-HL-38 (JP 07/12) — la note : celle du serveur dès que l'écho est à jour, sinon la note PROVISOIRE
 * calculée sur ce téléphone. Seule la copie de l'appelant (jamais celle d'un autre).
 */
function ScoreCard({ copy, lesson }: { copy: LocalCopy; lesson: StudyOfflineLesson }) {
  const { t, language } = useLanguage();
  const range = rangeOrders(lesson, copy.firstQuestionNumber, copy.lastQuestionNumber);
  const { score, maxScore } = provisionalScore(lesson.questions, range, copy.answers);
  // Revue OFF-1 (JP 07/12) : la note du serveur n'est officielle que sur une séance corrigée (jamais le 0 de
  // remplissage d'une copie acceptée pendant REPONSES_OUVERTES).
  const server = officialServerScore(copy);
  const ignored = copy.server?.ignoredQuestionIds.length ?? 0;
  return (
    <Card style={styles.scoreCard}>
      <Label style={{ color: colors.mossSoft }}>{t('study.session.myScore')}</Label>
      {server ? (
        <Text style={styles.scoreText}>
          {t('study.offline.serverScore', {
            score: fmtPoints(server.score, language),
            max: fmtPoints(server.maxScore ?? centsToPoints(maxScore), language),
          })}
        </Text>
      ) : (
        <>
          <Text style={styles.scoreText}>
            {t('study.offline.provisional', {
              score: fmtPoints(centsToPoints(score), language),
              max: fmtPoints(centsToPoints(maxScore), language),
            })}
          </Text>
          <Text style={styles.hint}>{t('study.offline.provisionalHint')}</Text>
        </>
      )}
      {ignored > 0 && <Text style={styles.hint}>{t('study.offline.ignored', { count: ignored })}</Text>}
    </Card>
  );
}

/** Une copie locale, rendue selon sa phase (§7.4). */
function CopyView({ copy, lesson, pilotView }: { copy: LocalCopy; lesson: StudyOfflineLesson; pilotView: boolean }) {
  const { t } = useLanguage();
  const [stopPicker, setStopPicker] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const phase = copy.phase;
  const range = rangeOrders(lesson, copy.firstQuestionNumber, phase === 'ANSWERING' ? null : copy.lastQuestionNumber);
  const inRange = useMemo(() => rangeOf(lesson.questions, range.first, range.last), [lesson, range.first, range.last]);
  const byId = useMemo(() => new Map(lesson.questions.map((q) => [q.id, q])), [lesson]);

  const answers = useMemo(() => {
    const map: Record<string, StudyAnswerValue | undefined> = {};
    for (const a of Object.values(copy.answers)) {
      const q = byId.get(a.questionId);
      const pts = phase !== 'ANSWERING' && q ? answerPoints(q, a) : null;
      map[a.questionId] = {
        valueText: a.valueText,
        valueOptions: a.valueOptions,
        done: !!a.done,
        verdict: a.verdict,
        points: pts == null ? null : centsToPoints(pts),
      };
    }
    return map;
  }, [copy.answers, byId, phase]);

  const answerable = inRange.filter(isAnswerable);
  const answeredCount = answerable.filter((q) => isStudyAnswered(q, answers[q.id])).length;

  const onAnswer = (q: StudyQuestionView, value: Pick<StudyAnswerValue, 'valueText' | 'valueOptions' | 'done'>) => {
    void setLocalAnswer(copy.clientId, { questionId: q.id, questionNumber: q.number, ...value });
  };
  const onReview = (q: StudyQuestionView, verdict: StudyVerdict) => {
    void setLocalVerdict(copy.clientId, q.id, verdict);
  };

  const onMemberCorrection = async () => {
    const ok = await confirmDialog(
      t('study.offline.memberStartCorrection'),
      t('study.offline.memberStartCorrectionConfirm'),
      t('study.offline.memberStartCorrection'),
    );
    if (ok) setStopPicker(true);
  };

  if (phase === 'ANSWERING') {
    return (
      <>
        <View style={styles.counter}>
          <Text style={styles.counterText}>{t('study.session.answered', { done: answeredCount, total: answerable.length })}</Text>
          {Object.keys(copy.answers).length > 0 && (
            <Text style={styles.counterText}>
              {' · '}
              {isLocalSynced(copy) ? t('study.session.save.saved') : t('study.offline.savedLocally')}
            </Text>
          )}
        </View>
        {/* D-ETU-07 : le pilote voit les réponses du manuel à la demande ; jamais le membre pendant la saisie (RG-HL-36). */}
        {pilotView && (
          <Pressable onPress={() => setShowKey((v) => !v)} hitSlop={6} style={styles.toggle}>
            <Ionicons name={showKey ? 'eye-off-outline' : 'eye-outline'} size={16} color={colors.moss} />
            <Text style={styles.link}>{showKey ? t('study.leader.hideKey') : t('study.leader.showKey')}</Text>
          </Pressable>
        )}
        <StudyQuestionList
          questions={pilotView ? inRange : withoutKeys(inRange)}
          answers={answers}
          mode="answer"
          showKey={pilotView && showKey}
          onAnswer={onAnswer}
        />
        {!pilotView && (
          <Button
            label={t('study.offline.memberStartCorrection')}
            onPress={() => void onMemberCorrection()}
            fullWidth
            height={50}
            style={{ marginTop: 18 }}
            iconLeft={<Ionicons name="swap-horizontal" size={18} color={colors.white} />}
          />
        )}
        {stopPicker && (
          <StopAfterSheet
            lesson={lesson}
            first={copy.firstQuestionNumber}
            title={t('study.offline.memberStartCorrection')}
            hint={t('study.offline.stopAfter')}
            onClose={() => setStopPicker(false)}
            onConfirm={(last) => {
              setStopPicker(false);
              void startLocalCorrection(copy.clientId, last);
            }}
          />
        )}
      </>
    );
  }

  if (phase === 'CORRECTING') {
    const writtenLeft = inRange.filter((q) => {
      const a = answers[q.id];
      return q.type === 'OUVERTE' && isStudyAnswered(q, a) && !a?.verdict;
    }).length;
    return (
      <>
        <Card variant="tinted" style={styles.notice}>
          <Ionicons name="swap-horizontal" size={20} color={colors.moss} />
          <Text style={styles.noticeText}>{t('study.session.correctionHint')}</Text>
        </Card>
        <Text style={styles.hint}>{t('study.offline.answersFrozen')}</Text>
        <Text style={styles.written}>
          {writtenLeft > 0 ? t('study.session.writtenLeft', { count: writtenLeft }) : t('study.session.writtenDone')}
        </Text>
        <ScoreCard copy={copy} lesson={lesson} />
        {/* RG-ETU-08 : PERSONNELLE masquée pendant l'échange des téléphones, même pour le pilote. */}
        <StudyQuestionList questions={inRange} answers={answers} mode="review" maskPersonal onReview={onReview} />
        {!pilotView && (
          <Button
            label={t('study.offline.closeCopy')}
            onPress={() => void closeLocalCopy(copy.clientId)}
            fullWidth
            height={50}
            style={{ marginTop: 18 }}
          />
        )}
      </>
    );
  }

  return (
    <>
      <ScoreCard copy={copy} lesson={lesson} />
      <View style={{ marginTop: 16 }}>
        {/* RG-ETU-08 / RG-HL-36 (revue OFF-1, JP 07/12) : PERSONNELLE toujours masquée en lecture, comme la lecture
            d'une séance TERMINEE en ligne — « Terminer » peut être touché par le voisin qui tient le téléphone. */}
        <StudyQuestionList questions={inRange} answers={answers} mode="read" maskPersonal />
      </View>
    </>
  );
}

/** Statut d'une séance du pilote, au vocabulaire des séances du serveur. */
function pilotStatus(p: LocalPilotSession): 'REPONSES_OUVERTES' | 'CORRECTION' | 'TERMINEE' {
  return p.finishedAt ? 'TERMINEE' : p.correctionAt ? 'CORRECTION' : 'REPONSES_OUVERTES';
}

/** §7.5.3 — panneau de pilotage hors ligne (repris de `LeaderPanel`). */
function PilotPanel({ pilot }: { pilot: LocalPilotSession }) {
  const { t } = useLanguage();
  const [stopPicker, setStopPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const status = pilotStatus(pilot);

  const onFinish = async () => {
    const ok = await confirmDialog(t('study.leader.finish'), t('study.leader.finishConfirm'), t('study.leader.finish'));
    if (ok) await pilotFinish(pilot.clientId);
  };
  const onCancel = async () => {
    const ok = await confirmDialog(t('study.leader.cancelTitle'), t('study.leader.cancelConfirm'), t('study.leader.cancel'), true);
    if (!ok || busy) return;
    setBusy(true);
    try {
      if (await cancelPilotSession(pilot.clientId)) {
        notify(t('study.tile.title'), t('study.leader.cancelled'));
        goBack();
      } else {
        notify(t('study.tile.title'), t('study.offline.cancelNeedsNetwork'));
      }
    } catch (e) {
      // D-HL-40 (b) (JP 08/12) : disque plein → la séance reste sur le téléphone, l'écran le dit.
      notify(t('study.tile.title'), isStudyDiskFull(e) ? t('errors.saveFailed') : t('offline.errors.generic'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card style={styles.leaderCard}>
      <Label style={{ color: colors.mossSoft }}>{t('study.leader.panel')}</Label>
      <Text style={styles.leaderStat}>
        {t(
          status === 'TERMINEE'
            ? 'study.offline.statusClosed'
            : status === 'CORRECTION'
              ? 'study.offline.statusCorrecting'
              : 'study.offline.statusAnswering',
        )}
      </Text>
      <Text style={styles.hint}>{t('study.offline.leaderOfflineNotice')}</Text>
      {status === 'REPONSES_OUVERTES' && (
        <>
          <Button label={t('study.leader.toCorrection')} onPress={() => setStopPicker(true)} fullWidth height={48} style={{ marginTop: 12 }} />
          <Button
            label={t('study.leader.cancel')}
            variant="danger"
            onPress={() => void onCancel()}
            disabled={busy}
            fullWidth
            height={44}
            style={{ marginTop: 8 }}
          />
        </>
      )}
      {status === 'CORRECTION' && (
        <Button label={t('study.leader.finish')} onPress={() => void onFinish()} fullWidth height={48} style={{ marginTop: 12 }} />
      )}
      {/* §7.10 : les résultats consolidés restent en ligne seulement. */}
      <Text style={styles.hint}>
        {t('study.leader.results')} · {t('offline.onlineOnly')}
      </Text>
      <StudyNotesText title={t('study.briefing.lessonNotes')} text={pilot.lesson.leaderNotes} />
      {stopPicker && (
        <StopAfterSheet
          lesson={pilot.lesson}
          first={pilot.startQuestionNumber}
          title={t('study.leader.toCorrection')}
          hint={t('study.leader.stopAfter')}
          onClose={() => setStopPicker(false)}
          onConfirm={(last) => {
            setStopPicker(false);
            void pilotStartCorrection(pilot.clientId, last);
          }}
        />
      )}
    </Card>
  );
}

/**
 * D-ETU-40 (JP 23/10) / §7.4 — « S'arrêter après la question : [N] » sur les questions de premier niveau à partir du
 * début de la séance ; défaut = la dernière de la leçon (renvoyée comme `null`, « fin de la leçon »).
 */
function StopAfterSheet({
  lesson,
  first,
  title,
  hint,
  onClose,
  onConfirm,
}: {
  lesson: StudyOfflineLesson;
  first: string | null;
  title: string;
  hint: string;
  onClose: () => void;
  onConfirm: (lastQuestionNumber: string | null) => void;
}) {
  const { t } = useLanguage();
  const firstOrder = orderOfTopNumber(lesson.questions, first) ?? -Infinity;
  const top = lesson.questions.filter((q) => !q.parentId && !!q.number && q.orderIndex >= firstOrder);
  const last = top[top.length - 1]?.number ?? null;
  const [pick, setPick] = useState<string | null>(last);
  const cut = !!pick && pick !== last;
  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.modalCard}>
          <Text style={styles.modalTitle}>{title}</Text>
          <Text style={styles.modalHint}>{hint}</Text>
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
                  <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} size={18} color={selected ? colors.moss : colors.ink3} />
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
            {cut ? t('study.leader.stopAfterCut', { number: pick }) : t('study.leader.toCorrectionConfirm')}
          </Text>
          <Button label={title} onPress={() => onConfirm(cut ? pick : null)} disabled={!pick} fullWidth height={48} style={{ marginTop: 14 }} />
          <Button label={t('common.cancel')} variant="ghost" onPress={onClose} fullWidth height={44} style={{ marginTop: 8 }} />
        </View>
      </View>
    </Modal>
  );
}

/**
 * RG-HIS-09 (JP 30/11), repris pour les copies papier hors ligne : 0 ≤ note ≤ barème, au plus 2 décimales (virgule
 * acceptée) ; null si invalide — même règle que `parseScore` du lot HIS.
 */
function parseScore(value: string, max: number): number | null {
  const v = value.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return null;
  const n = Number(v);
  return n <= max ? n : null;
}

/**
 * D-ETU-48 / D-HL-08 (JP 07/12) — copies papier de la séance du pilote (correction et terminée seulement) : personnes
 * de l'assemblée téléchargées avec l'état (`people`, pilote seulement), note sur le barème de la plage, envoyées avec
 * la séance.
 */
function PaperCopies({ pilot }: { pilot: LocalPilotSession }) {
  const { t, language } = useLanguage();
  const { me } = useAuth();
  const pkg = useStudyPackage();
  const people = stateAssembly(pkg.state, pilot.unitId)?.people ?? null;
  const range = rangeOrders(pilot.lesson, pilot.startQuestionNumber, pilot.lastQuestionNumber);
  const max = centsToPoints(provisionalScore(pilot.lesson.questions, range, {}).maxScore);
  const rows = people
    ? [
        ...people.members
          .filter((m) => m.userId !== me?.id)
          .map((m) => ({ key: `u:${m.userId}`, userId: m.userId, guestId: undefined, name: m.fullName, guest: false })),
        ...people.guests.map((g) => ({ key: `g:${g.guestId}`, userId: undefined, guestId: g.guestId, name: g.fullName, guest: true })),
      ]
    : [];
  return (
    <View style={{ marginTop: 22 }}>
      <Label style={styles.blockLabel}>{t('study.offline.paperTitle')}</Label>
      <Text style={styles.hint}>{t('study.offline.paperOfflineHint')}</Text>
      {!people || rows.length === 0 ? (
        <Text style={styles.hint}>{t('study.offline.paperNoPeople')}</Text>
      ) : (
        rows.map((r) => (
          <PaperRow
            key={r.key}
            name={r.name}
            guest={r.guest}
            max={max}
            saved={pilot.paperCopies[r.key]?.score ?? null}
            language={language}
            onSave={async (score) => {
              const failedBefore = getStudyLocal().writeFailedAt;
              const ok = await setPaperCopy(pilot.clientId, { userId: r.userId, guestId: r.guestId, displayName: r.name }, score);
              // D-HL-40 (b) (JP 08/12) : refus du disque ≠ « réseau nécessaire ».
              if (!ok && getStudyLocal().writeFailedAt !== failedBefore) {
                notify(t('study.offline.paperTitle'), t('errors.saveFailed'));
              } else if (!ok && score == null) notify(t('study.offline.paperTitle'), t('offline.onlineOnlyHint'));
            }}
          />
        ))
      )}
    </View>
  );
}

function PaperRow({
  name,
  guest,
  max,
  saved,
  language,
  onSave,
}: {
  name: string;
  guest: boolean;
  max: number;
  saved: number | null;
  language: string;
  onSave: (score: number | null) => Promise<void>;
}) {
  const { t } = useLanguage();
  const [value, setValue] = useState(saved == null ? '' : String(saved));
  const trimmed = value.trim();
  const parsed = trimmed === '' ? null : parseScore(trimmed, max);
  const invalid = trimmed !== '' && parsed == null;
  const dirty = trimmed === '' ? saved != null : parsed != null && parsed !== saved;
  return (
    <View style={styles.paperRow}>
      <View style={styles.paperLine}>
        <View style={{ flex: 1 }}>
          <Text style={styles.paperName} numberOfLines={1}>
            {name}
          </Text>
          {guest && <Text style={styles.guestBadge}>{t('study.withoutAppBadge')}</Text>}
        </View>
        <Field
          value={value}
          onChangeText={setValue}
          keyboardType="decimal-pad"
          placeholder={t('study.offline.paperScorePlaceholder')}
          style={[styles.scoreInput, invalid && styles.scoreInputInvalid]}
        />
        <Text style={styles.outOf}>/ {fmtPoints(max, language)}</Text>
      </View>
      {invalid && <Text style={styles.invalidText}>{t('study.offline.paperInvalid', { max: fmtPoints(max, language) })}</Text>}
      {dirty && (
        <Button
          label={trimmed === '' ? t('study.offline.paperRemove') : t('study.offline.paperSave')}
          variant="soft"
          height={38}
          onPress={() => void onSave(parsed)}
          style={{ marginTop: 6, alignSelf: 'flex-end' }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center' },
  kicker: { marginTop: 10, fontFamily: fonts.mono, fontSize: 11, color: colors.clay, letterSpacing: 1.2, textTransform: 'uppercase' },
  title: { fontFamily: fonts.serif, fontSize: 26, color: colors.ink, letterSpacing: -0.4, marginTop: 4 },
  subtitle: { fontFamily: fonts.serif, fontStyle: 'italic', fontSize: 15, color: colors.ink2, marginTop: 4 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10, marginBottom: 6 },
  meta: { flex: 1, fontFamily: fonts.sans, fontSize: 13, color: colors.ink3 },
  offlinePill: {
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 99,
    borderWidth: 1,
    borderColor: colors.earthDeep,
    color: colors.earthDeep,
    overflow: 'hidden',
  },
  empty: { marginTop: 20, paddingHorizontal: 20, paddingVertical: 24, alignItems: 'center', gap: 10 },
  emptyText: { fontFamily: fonts.sans, fontSize: 13.5, color: colors.ink2, lineHeight: 20, textAlign: 'center' },
  syncRow: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radii.sm,
    backgroundColor: colors.paper2,
  },
  syncRejected: { borderWidth: 1, borderColor: colors.clay },
  syncText: { flex: 1, fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink2 },
  blockLabel: { marginTop: 22, marginBottom: 4 },
  counter: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 14, marginBottom: 10 },
  counterText: { fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.moss },
  written: { marginTop: 10, marginBottom: 6, fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.moss },
  hint: { marginTop: 8, fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, lineHeight: 18 },
  notice: { marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  noticeText: { flex: 1, fontFamily: fonts.sans, fontSize: 13, lineHeight: 19, color: colors.ink2 },
  toggle: { marginTop: 4, marginBottom: 8, flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  link: { fontFamily: fonts.sans, fontSize: 13.5, fontWeight: '600', color: colors.moss },
  scoreCard: { marginTop: 16, marginBottom: 12, paddingHorizontal: 20, paddingVertical: 18, alignItems: 'flex-start' },
  scoreText: { marginTop: 6, fontFamily: fonts.serif, fontSize: 24, color: colors.moss, letterSpacing: -0.3 },
  leaderCard: { marginTop: 14, paddingHorizontal: 16, paddingVertical: 14, gap: 4 },
  leaderStat: { marginTop: 8, fontFamily: fonts.serif, fontSize: 18, color: colors.ink },
  paperRow: { marginTop: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.hair },
  paperLine: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  paperName: { fontFamily: fonts.sans, fontSize: 14, color: colors.ink },
  guestBadge: { marginTop: 2, fontFamily: fonts.sans, fontSize: 11.5, color: colors.ink3 },
  scoreInput: { width: 84, paddingVertical: 8, paddingHorizontal: 10, textAlign: 'right' },
  scoreInputInvalid: { borderColor: colors.clay },
  outOf: { fontFamily: fonts.mono, fontSize: 12, color: colors.ink3 },
  invalidText: { marginTop: 4, fontFamily: fonts.sans, fontSize: 12, color: colors.clay },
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
