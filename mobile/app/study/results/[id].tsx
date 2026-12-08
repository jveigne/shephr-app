import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ActivityIndicator,
  RefreshControl,
  Modal,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Label from '@/components/Label';
import Button from '@/components/Button';
import Field from '@/components/Field';
import SelectField from '@/components/SelectField';
import ErrorBanner from '@/components/ErrorBanner';
import StudyCityLock from '@/components/StudyCityLock';
import CalebAssemblyLock from '@/components/CalebAssemblyLock';
import { StudyCopySheet } from '@/components/StudyQuestionList';
import { colors, fonts, radii } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import {
  addStudyPaperCopy,
  adjustStudyAnswer,
  deleteStudyPaperCopy,
  getStudyCopy,
  getStudyResults,
  studyErrorMessage,
  updateStudyPaperCopy,
  type StudyCopyDetail,
  type StudyCopyResult,
  type StudyQuestionView,
  type StudySessionResults,
  type StudyVerdict,
} from '@/services/assemblyApi';
import { hierarchyAccessDenied, studyCityAccessDenied } from '@/services/entitlementsApi';
import { useEntitlementsChanged } from '@/hooks/useEntitlementsChanged';
import { READ_TIMEOUT_MS, isTransportFailure } from '@/services/offline/network';
import { fmtPoints, toLocalDate } from '@/utils/format';
import { fmtIsoDay } from '@/utils/meetingReport';
import { confirmDialog, notify } from '@/utils/dialogs';
import { goBack } from '@/utils/navigation';

/**
 * Étude de l'assemblée (plan 21/10, §6.3) — RÉSULTATS d'une séance.
 *
 * <p>RG-ETU-14 : liste des copies (nom, source, note) pour tout lecteur de l'assemblée
 * (`canView`), jamais leur contenu. Pour le DIRIGEANT (`leader`, D-ETU-07) :
 * <ul>
 *   <li>*Ajouter une copie papier* (D-ETU-13) — un répondant sans copie (`withoutCopy`) et sa note,
 *       même séance terminée (rattrapage d'un absent) ; note ≤ max (STUDY_SCORE_OUT_OF_RANGE) ;
 *       D-ETU-48 (JP 23/10) : à partir de CORRECTION seulement, une fois la plage fixée ;</li>
 *   <li>modifier / supprimer une note papier ;</li>
 *   <li>ouvrir une copie APP (RG-ETU-13, réponses personnelles comprises — RG-ETU-18) et ajuster les
 *       points de toute question notée, à tout moment (D-ETU-12, RG-ETU-07b).</li>
 * </ul>
 * L'auteur d'une copie peut aussi ouvrir la sienne (RG-ETU-13), en lecture.
 *
 * <p>D-BER-06 / RG-BER-26 (JP 29/10) : copie papier (ajout, modification, suppression) et ajustement
 * (points, avis) sont des ÉCRITURES DE PILOTAGE — gratuites sur l'assemblée gratuite du dirigeant,
 * offre Caleb (`HIERARCHIE_SUIVI`, droit personnel, axe CHAÎNE) ailleurs. Le droit vient du SERVEUR
 * (`results.canPilot`, absent = vrai) : sans lui, ces actions sont masquées et un verrou Caleb
 * compact les remplace ; la lecture des copies reste ouverte au dirigeant. Un 403 `HIERARCHIE_SUIVI`
 * reçu malgré tout (droit retiré entre-temps, RG-BER-23) → relecture + verrou, jamais un toast.
 *
 * <p>D-ETU-46 (JP 23/10) : les copies de RATTRAPAGE (absents, répondues seuls après la séance)
 * figurent dans la liste avec la pastille « rattrapage » ; le dirigeant voit combien attendent son
 * avis (`pendingReview` du serveur) et donne *Juste* / *À préciser* / *À revoir* sur leurs ouvertes
 * depuis la copie (ajustement `PATCH …/answers/{questionId}` avec `verdict`, points calculés par le
 * serveur). D-ETU-38 : la plage de la séance est rappelée sous le titre.
 *
 * <p>Lot HIS (JP 30/11, contrat `30_11_2026/04_Contrat_Bertoua_Historique.md`) :
 * <ul>
 *   <li>D-HIS-09 : la copie papier vise un répondant (`withoutCopy`, `{ userId }`) OU une personne
 *       sans l'application de l'assemblée (`guestsWithoutCopy`, `{ guestId }`), mêmes règles
 *       (D-ETU-46 / 48) ;</li>
 *   <li>D-HIS-10 : une copie `withoutApp` porte la pastille « Sans l'application » (servie aux seuls
 *       dirigeants de l'assemblée) ; liste clée par `id`, jamais `userId` (nullable) ;</li>
 *   <li>D-HIS-01 : une séance `historical` s'ouvre comme une séance terminée, avec le bandeau
 *       « Séance saisie dans l'historique — notes seules ».</li>
 * </ul>
 *
 * <p>D-ETU-51 (JP 27/10) : lus par la hiérarchie au-dessus de l'assemblée, les résultats exigent
 * ETUDE_SUIVI sur sa ville — sur 403 `MODULE_ACCESS_DENIED` / `ETUDE_SUIVI`, `StudyCityLock`
 * remplace l'erreur (contrat 27/10 §9.1), sans aucun paiement (D-ABO-13).
 */
export default function StudyResultsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const sessionId = typeof id === 'string' ? id : '';
  const { t, language } = useLanguage();
  const { me } = useAuth();

  const [results, setResults] = useState<StudySessionResults | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [copy, setCopy] = useState<StudyCopyDetail | null>(null);
  const [copyLoading, setCopyLoading] = useState<string | null>(null);
  const [paperOpen, setPaperOpen] = useState(false);
  const [editing, setEditing] = useState<StudyCopyResult | null>(null);
  // Contrat 27/10 §9.1 : 403 ETUDE_SUIVI → verrou à la place du contenu, jamais un message d'erreur.
  // D-ESS-16 (JP 30/11) : `nodeId` (la ville du 403) gardé pour proposer son année offerte Néhémie.
  const [locked, setLocked] = useState<{ canSubscribe: boolean; nodeId: string | null } | null>(null);
  // RG-BER-23 (JP 29/10) : 403 HIERARCHIE_SUIVI reçu sur une écriture de pilotage.
  const [pilotDenied, setPilotDenied] = useState(false);

  const load = useCallback(async () => {
    if (!sessionId) return;
    try {
      const r = await getStudyResults(sessionId, { timeout: READ_TIMEOUT_MS });
      setResults(r);
      // Le serveur fait foi : un droit rouvert (Caleb pris entre-temps) lève le verrou local.
      if (r.canPilot !== false) setPilotDenied(false);
      setError(null);
      setLocked(null);
    } catch (e: any) {
      const denied = studyCityAccessDenied(e);
      if (denied) {
        setLocked({ canSubscribe: denied.canSubscribe, nodeId: denied.nodeId });
        setError(null);
      } else {
        // RG-HL-30 (JP 07/12, lot OFF-1, §7.10) : en ligne seulement — délai court, « Disponible avec du réseau » plutôt qu'un
        // spinner sans fin ou une erreur technique quand le réseau manque.
        setError(isTransportFailure(e) ? t('offline.onlineOnly') : studyErrorMessage(e, t));
      }
    } finally {
      setLoading(false);
    }
  }, [sessionId, t]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  // D-ESS-01 (JP 30/11) : année offerte Caleb activée depuis le verrou de pilotage → résultats relus
  // (`canPilot` du serveur lève `pilotDenied`) sans relancer l'app. D-ESS-16 (JP 30/11) : idem pour
  // l'année offerte Néhémie activée depuis le verrou ETUDE_SUIVI.
  useEntitlementsChanged(() => {
    void load();
  });

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  const openCopy = async (c: StudyCopyResult) => {
    if (copyLoading) return;
    setCopyLoading(c.id);
    try {
      setCopy(await getStudyCopy(c.id));
    } catch (e: any) {
      notify(t('study.tile.title'), studyErrorMessage(e, t));
    } finally {
      setCopyLoading(null);
    }
  };

  /**
   * RG-BER-23 (D-BER-02, JP 29/10) : 403 HIERARCHIE_SUIVI sur une écriture de pilotage → verrou Caleb
   * (relecture des résultats), jamais un toast. Vrai si l'erreur est traitée ici.
   */
  const onPilotError = (e: unknown): boolean => {
    if (!hierarchyAccessDenied(e)) return false;
    setPilotDenied(true);
    setPaperOpen(false);
    setEditing(null);
    void load();
    return true;
  };

  const onAdjust = async (q: StudyQuestionView, points: number): Promise<boolean> => {
    if (!copy) return false;
    try {
      setCopy(await adjustStudyAnswer(copy.copy.id, q.id, { points }));
      void load();
      return true;
    } catch (e: any) {
      if (!onPilotError(e)) notify(t('study.tile.title'), studyErrorMessage(e, t));
      return false;
    }
  };

  /** D-ETU-46 (JP 23/10) : avis sur une ouverte d'un rattrapage — le serveur applique le barème. */
  const onVerdict = async (q: StudyQuestionView, verdict: StudyVerdict): Promise<boolean> => {
    if (!copy) return false;
    try {
      setCopy(await adjustStudyAnswer(copy.copy.id, q.id, { verdict }));
      void load();
      return true;
    } catch (e: any) {
      if (!onPilotError(e)) notify(t('study.tile.title'), studyErrorMessage(e, t));
      return false;
    }
  };

  const header = (
    <View style={styles.headerRow}>
      <Pressable onPress={() => goBack()} hitSlop={10} accessibilityLabel={t('common.back')}>
        <Ionicons name="chevron-back" size={22} color={colors.ink2} />
      </Pressable>
    </View>
  );

  if (loading && !results) {
    return (
      <ScreenShell withTabBar={false}>
        {header}
        <View style={styles.loadingBox}>
          <ActivityIndicator color={colors.moss} />
        </View>
      </ScreenShell>
    );
  }

  if (locked) {
    return (
      <ScreenShell withTabBar={false}>
        {header}
        <Text style={styles.kicker}>{t('study.results.kicker')}</Text>
        <StudyCityLock localityId={locked.nodeId} />
      </ScreenShell>
    );
  }

  if (!results) {
    return (
      <ScreenShell withTabBar={false}>
        {header}
        <ErrorBanner message={error ?? t('study.errors.generic')} onRetry={load} />
      </ScreenShell>
    );
  }

  const s = results.session;
  const leader = results.leader;
  const lesson = s.lessonTitle
    ? t('study.lessonTitled', { number: s.lessonNumber, title: s.lessonTitle })
    : t('study.lesson', { number: s.lessonNumber });
  const day = fmtIsoDay(toLocalDate(new Date(s.finishedAt ?? s.openedAt)), t);
  // D-ETU-38 (JP 23/10) : plage de la séance (bornes du serveur seulement — pas de questions ici).
  const range =
    s.firstQuestionNumber && s.lastQuestionNumber
      ? t('study.range', { first: s.firstQuestionNumber, last: s.lastQuestionNumber })
      : null;
  // D-ETU-46 (JP 23/10) : copies dont des ouvertes attendent l'avis du dirigeant.
  const toReview = leader ? results.copies.filter((c) => c.pendingReview).length : 0;
  const paperTooEarly = s.status === 'REPONSES_OUVERTES';
  // D-BER-06 / RG-BER-26 (JP 29/10) : écritures de pilotage selon le SERVEUR (absent = vrai).
  const pilot = leader && results.canPilot !== false && !pilotDenied;
  // D-HIS-09 (JP 30/11) : personnes sans l'application sans copie (absent d'un serveur antérieur = []).
  const guestsWithoutCopy = results.guestsWithoutCopy ?? [];
  const nobodyWithout = results.withoutCopy.length === 0 && guestsWithoutCopy.length === 0;

  return (
    <ScreenShell
      withTabBar={false}
      refreshControl={<RefreshControl tintColor={colors.moss} refreshing={refreshing} onRefresh={onRefresh} />}
    >
      {header}
      <Text style={styles.kicker}>{t('study.results.kicker')}</Text>
      <Text style={styles.title}>{lesson}</Text>
      <Text style={styles.subtitle}>
        {[s.unitName, day, t(`study.status.${s.status}`)].filter(Boolean).join(' · ')}
      </Text>
      <Text style={styles.meta}>
        {[s.moduleCode, s.moduleName].filter(Boolean).join(' · ')} — {t('study.results.outOf', { max: fmtPoints(s.maxScore, language) })}
      </Text>
      {!!range && <Text style={styles.range}>{range}</Text>}
      {/* D-HIS-01 (JP 30/11) : séance saisie dans l'historique. */}
      {(s.historical ?? false) && (
        <Card variant="tinted" style={styles.reviewCard}>
          <Ionicons name="time-outline" size={20} color={colors.moss} />
          <Text style={styles.reviewText}>{t('study.historicalBanner')}</Text>
        </Card>
      )}

      {!!error && <ErrorBanner message={error} onRetry={load} />}

      {toReview > 0 && (
        <Card variant="tinted" style={styles.reviewCard}>
          <Ionicons name="chatbubble-ellipses-outline" size={20} color={colors.earthDeep} />
          <Text style={styles.reviewText}>{t('study.results.toReview', { count: toReview })}</Text>
        </Card>
      )}

      {/* D-ETU-48 (JP 23/10, avenant 05 §8) : copie papier à partir de CORRECTION seulement (plage
          fixée) — en REPONSES_OUVERTES le serveur répond STUDY_PAPER_COPY_TOO_EARLY. */}
      {pilot && paperTooEarly && <Text style={styles.muted}>{t('study.results.paperTooEarly')}</Text>}
      {/* D-BER-02 (JP 29/10) : sans Caleb sur cette assemblée, un verrou neutre (aucun prix, D-OFF-09)
          remplace la copie papier et l'ajustement. */}
      {leader && !pilot && <CalebAssemblyLock compact body={t('study.lock.pilotCaleb')} />}
      {pilot && !paperTooEarly && (
        <Button
          label={t('study.results.addPaper')}
          variant="soft"
          fullWidth
          height={46}
          style={{ marginTop: 16 }}
          disabled={nobodyWithout}
          iconLeft={<Ionicons name="document-text-outline" size={18} color={colors.mossDeep} />}
          onPress={() => setPaperOpen(true)}
        />
      )}
      {pilot && !paperTooEarly && nobodyWithout && (
        <Text style={styles.muted}>{t('study.results.noneWithout')}</Text>
      )}

      <Label style={styles.blockLabel}>{t('study.results.copies', { count: results.copies.length })}</Label>
      {results.copies.length === 0 ? (
        <Card variant="paper2" style={styles.empty}>
          <Ionicons name="people-outline" size={26} color={colors.ink3} />
          <Text style={styles.emptyText}>{t('study.results.noCopies')}</Text>
        </Card>
      ) : (
        <View style={styles.list}>
          {results.copies.map((c) => {
            const paper = c.source === 'PAPIER';
            const catchUp = c.source === 'RATTRAPAGE';
            // D-HIS-09 (JP 30/11) : `userId` nul pour une personne sans l'application.
            const mine = !!c.userId && c.userId === me?.id;
            // RG-ETU-13 : le contenu d'une copie APP n'est lisible que par son auteur et le dirigeant.
            // D-BER-06 (JP 29/10) : modifier une note papier = pilotage ; ouvrir une copie APP = lecture.
            const onPress = leader
              ? paper
                ? pilot
                  ? () => setEditing(c)
                  : undefined
                : () => void openCopy(c)
              : mine && !paper
                ? () => void openCopy(c)
                : undefined;
            return (
              <Pressable
                key={c.id}
                onPress={onPress}
                disabled={!onPress}
                style={({ pressed }) => [styles.row, { opacity: pressed ? 0.9 : 1 }]}
              >
                <View style={{ flex: 1 }}>
                  <View style={styles.nameRow}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {c.displayName}
                    </Text>
                    {paper && <Text style={styles.paperPill}>{t('study.results.paper')}</Text>}
                    {catchUp && <Text style={[styles.paperPill, styles.catchUpPill]}>{t('study.results.catchUp')}</Text>}
                    {/* D-HIS-10 (JP 30/11) : personne sans l'application. */}
                    {(c.withoutApp ?? false) && (
                      <Text style={[styles.paperPill, styles.catchUpPill]}>{t('study.withoutAppBadge')}</Text>
                    )}
                  </View>
                  {leader && c.pendingReview && (
                    <Text style={styles.reviewMeta}>{t('study.results.pendingReview')}</Text>
                  )}
                  {!paper && (
                    <Text style={styles.rowMeta}>{t('study.results.answeredCount', { count: c.answeredCount })}</Text>
                  )}
                </View>
                {copyLoading === c.id ? (
                  <ActivityIndicator color={colors.moss} />
                ) : (
                  <Text style={styles.score}>
                    {t('study.score', { score: fmtPoints(c.score, language), max: fmtPoints(c.maxScore, language) })}
                  </Text>
                )}
                {onPress && <Ionicons name="chevron-forward" size={18} color={colors.ink3} />}
              </Pressable>
            );
          })}
        </View>
      )}

      <StudyCopySheet
        copy={copy}
        onAdjust={pilot ? onAdjust : undefined}
        onVerdict={pilot ? onVerdict : undefined}
        onClose={() => setCopy(null)}
      />
      {pilot && (
        <PaperModal
          visible={paperOpen}
          results={results}
          onPilotError={onPilotError}
          onClose={() => setPaperOpen(false)}
          onSaved={() => {
            setPaperOpen(false);
            void load();
          }}
        />
      )}
      {pilot && (
        <EditPaperModal
          key={editing?.id ?? 'none'}
          copy={editing}
          onPilotError={onPilotError}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
    </ScreenShell>
  );
}

/** Note saisie : nombre ≥ 0 et ≤ max (STUDY_SCORE_OUT_OF_RANGE), 2 décimales au plus. */
function parseScore(value: string, max: number): number | null {
  const n = Number(value.replace(',', '.'));
  if (value.trim() === '' || !Number.isFinite(n) || n < 0 || n > max) return null;
  return Math.round(n * 100) / 100;
}

/**
 * D-ETU-13 — copie papier d'un répondant sans copie (note seule). D-HIS-09 (JP 30/11) : ou d'une
 * personne sans l'application (`guestsWithoutCopy`), listée après les comptes avec la mention
 * « Sans l'application » ; envoi `{ guestId, score }`.
 */
function PaperModal({
  visible,
  results,
  onPilotError,
  onClose,
  onSaved,
}: {
  visible: boolean;
  results: StudySessionResults;
  /** RG-BER-23 (JP 29/10) : 403 HIERARCHIE_SUIVI → verrou Caleb, pas de toast. */
  onPilotError: (e: unknown) => boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, language } = useLanguage();
  // D-HIS-09 (JP 30/11) : `SelectField` n'a pas de sections — la personne sans l'application porte
  // la mention dans son libellé (écart §13 du contrat) ; `kind` dit quel identifiant envoyer.
  const options: PaperOption[] = [
    ...results.withoutCopy.map((m) => ({ id: `u:${m.userId}`, personId: m.userId, guest: false, name: m.fullName })),
    ...(results.guestsWithoutCopy ?? []).map((g) => ({
      id: `g:${g.guestId}`,
      personId: g.guestId,
      guest: true,
      name: `${g.fullName} — ${t('study.withoutAppBadge')}`,
    })),
  ];
  const [pick, setPick] = useState<PaperOption | null>(null);
  const [score, setScore] = useState('');
  const [saving, setSaving] = useState(false);
  const max = results.session.maxScore;
  const parsed = parseScore(score, max);

  const close = () => {
    setPick(null);
    setScore('');
    onClose();
  };

  const save = async () => {
    if (!pick || parsed == null) return;
    setSaving(true);
    try {
      await addStudyPaperCopy(
        results.session.id,
        pick.guest ? { guestId: pick.personId, score: parsed } : { userId: pick.personId, score: parsed },
      );
      setPick(null);
      setScore('');
      onSaved();
    } catch (e: any) {
      if (!onPilotError(e)) notify(t('study.tile.title'), studyErrorMessage(e, t));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal transparent animationType="fade" visible={visible} onRequestClose={close}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
        <View style={styles.modalCard}>
          <Text style={styles.modalTitle}>{t('study.results.addPaper')}</Text>
          <Text style={styles.modalHint}>{t('study.results.addPaperHint')}</Text>
          {/* `inline` : une liste déroulante en modale DANS une modale bloquerait l'écran (SelectField). */}
          <SelectField label={t('study.results.member')} options={options} pick={pick} onChange={setPick} inline />
          <Label style={{ marginTop: 12, marginBottom: 6 }}>{t('study.results.scoreOutOf', { max: fmtPoints(max, language) })}</Label>
          <Field value={score} onChangeText={setScore} keyboardType="decimal-pad" placeholder="0" />
          {score.trim() !== '' && parsed == null && (
            <Text style={styles.invalid}>{t('study.results.invalidScore', { max: fmtPoints(max, language) })}</Text>
          )}
          <Button
            label={t('common.save')}
            onPress={save}
            loading={saving}
            disabled={!pick || parsed == null}
            fullWidth
            height={48}
            style={{ marginTop: 16 }}
          />
          <Button label={t('common.cancel')} variant="ghost" onPress={close} fullWidth height={44} style={{ marginTop: 8 }} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** D-HIS-09 (JP 30/11) — option du choix de la copie papier : compte ou personne sans l'application. */
type PaperOption = { id: string; personId: string; guest: boolean; name: string };

/** Modifier / supprimer la note d'une copie PAPIER (une copie APP se règle question par question). */
function EditPaperModal({
  copy,
  onPilotError,
  onClose,
  onSaved,
}: {
  copy: StudyCopyResult | null;
  /** RG-BER-23 (JP 29/10) : 403 HIERARCHIE_SUIVI → verrou Caleb, pas de toast. */
  onPilotError: (e: unknown) => boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, language } = useLanguage();
  // Monté avec `key = copy.id` : la note initiale est reprise à chaque ouverture.
  const [score, setScore] = useState(copy ? fmtPoints(copy.score, language) : '');
  const [busy, setBusy] = useState(false);
  if (!copy) return null;
  const parsed = parseScore(score, copy.maxScore);

  const save = async () => {
    if (parsed == null) return;
    setBusy(true);
    try {
      await updateStudyPaperCopy(copy.id, parsed);
      onSaved();
    } catch (e: any) {
      if (!onPilotError(e)) notify(t('study.tile.title'), studyErrorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const ok = await confirmDialog(
      t('study.results.deletePaper'),
      t('study.results.deletePaperConfirm', { name: copy.displayName }),
      t('common.delete'),
      true,
    );
    if (!ok) return;
    setBusy(true);
    try {
      await deleteStudyPaperCopy(copy.id);
      onSaved();
    } catch (e: any) {
      if (!onPilotError(e)) notify(t('study.tile.title'), studyErrorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
        <View style={styles.modalCard}>
          <Text style={styles.modalTitle}>{copy.displayName}</Text>
          <Text style={styles.modalHint}>{t('study.results.editPaper')}</Text>
          <Label style={{ marginTop: 12, marginBottom: 6 }}>
            {t('study.results.scoreOutOf', { max: fmtPoints(copy.maxScore, language) })}
          </Label>
          <Field value={score} onChangeText={setScore} keyboardType="decimal-pad" />
          {parsed == null && (
            <Text style={styles.invalid}>{t('study.results.invalidScore', { max: fmtPoints(copy.maxScore, language) })}</Text>
          )}
          <Button
            label={t('common.save')}
            onPress={save}
            loading={busy}
            disabled={parsed == null}
            fullWidth
            height={48}
            style={{ marginTop: 16 }}
          />
          <Button label={t('study.results.deletePaper')} variant="danger" onPress={remove} disabled={busy} fullWidth height={44} style={{ marginTop: 8 }} />
          <Button label={t('common.cancel')} variant="ghost" onPress={onClose} fullWidth height={44} style={{ marginTop: 8 }} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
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
  subtitle: { fontFamily: fonts.sans, fontSize: 13.5, color: colors.ink2, marginTop: 6 },
  meta: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, marginTop: 2 },
  loadingBox: { marginTop: 40, alignItems: 'center' },
  blockLabel: { marginTop: 22, marginBottom: 8 },
  muted: { marginTop: 6, fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3 },
  empty: { paddingHorizontal: 20, paddingVertical: 22, alignItems: 'center', gap: 8 },
  emptyText: { fontFamily: fonts.sans, fontSize: 13.5, color: colors.ink2, lineHeight: 20, textAlign: 'center' },
  list: { gap: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: radii.md,
    backgroundColor: colors.paper,
    borderWidth: 1,
    borderColor: colors.hair,
  },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowTitle: { flexShrink: 1, fontFamily: fonts.serif, fontSize: 16, color: colors.ink },
  rowMeta: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, marginTop: 2 },
  paperPill: {
    fontFamily: fonts.mono,
    fontSize: 9.5,
    color: colors.earthDeep,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 99,
    borderWidth: 1,
    borderColor: colors.earth,
    overflow: 'hidden',
  },
  score: { fontFamily: fonts.mono, fontSize: 14, color: colors.moss },
  catchUpPill: { color: colors.moss, borderColor: colors.moss },
  range: { marginTop: 4, fontFamily: fonts.mono, fontSize: 12, color: colors.moss, letterSpacing: 0.4 },
  reviewCard: { marginTop: 16, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  reviewText: { flex: 1, fontFamily: fonts.sans, fontSize: 13.5, lineHeight: 19, color: colors.ink2 },
  reviewMeta: { marginTop: 2, fontFamily: fonts.sans, fontSize: 12.5, fontWeight: '600', color: colors.earthDeep },
  backdrop: { flex: 1, backgroundColor: colors.mossDeep + 'B3', justifyContent: 'center', paddingHorizontal: 24 },
  modalCard: {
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
  invalid: { marginTop: 6, fontFamily: fonts.sans, fontSize: 12.5, color: colors.clay },
});
