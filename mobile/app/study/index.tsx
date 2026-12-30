import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ActivityIndicator,
  RefreshControl,
  Modal,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Label from '@/components/Label';
import Button from '@/components/Button';
import Field from '@/components/Field';
import ErrorBanner from '@/components/ErrorBanner';
import CalebAssemblyLock from '@/components/CalebAssemblyLock';
import {
  StudyLanguagePill,
  StudyMemberActions,
  StudyNotesText,
  studyLanguagesToMark,
} from '@/components/StudyQuestionList';
import { colors, fonts, radii } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { isAttachedAccount } from '@/services/authApi';
import {
  confirmOfflineStudySession,
  deleteHistoricalStudySession,
  deleteOfflineStudySession,
  finishStudySession,
  getStudyMe,
  getStudyProgressOverview,
  openStudySession,
  studyErrorCode,
  studyErrorMessage,
  type StudyAssemblyOverview,
  type StudyCatchUp,
  type StudyLesson,
  type StudySessionSummary,
  type StudyUnitForAssembly,
} from '@/services/assemblyApi';
import { hierarchyAccessDenied } from '@/services/entitlementsApi';
import { newEventClientId } from '@/services/eventQueue';
import { useEntitlementsChanged } from '@/hooks/useEntitlementsChanged';
import { readLeaderUnit, writeLeaderUnit } from '@/services/studyLeaderUnit';
import { DIRECT_WRITE_TIMEOUT_MS, getNetworkSnapshot, isTransportFailure, useNetworkStatus } from '@/services/offline/network';
import { runSync, useSyncRunState } from '@/services/offline/orchestrator';
import { useOfflineResource } from '@/services/offline/useOfflineResource';
import {
  assemblyCatalog,
  coveredOf,
  lessonByChapter,
  lessonDone,
  meetingDay,
  nextStartNumber,
  useStudyPackage,
  type StudyOfflineAssembly,
  type StudyOfflineContent,
  type StudyOfflineLesson,
  type StudyOfflineUnit,
} from '@/services/offline/studyPackage';
import {
  isLocalSynced,
  isStudyDiskFull,
  officialServerScore,
  localCoverage,
  openLocalCopy,
  startPilotSession,
  useStudyLocal,
  useStudyWriteFailed,
  type LocalCopy,
  type LocalPilotSession,
} from '@/services/offline/studyLocal';
import { fmtPoints, toLocalDate } from '@/utils/format';
import { offlineFailureReason } from '@/utils/offlineErrors';
import { fmtIsoDay } from '@/utils/meetingReport';
import { confirmDialog, notify } from '@/utils/dialogs';
import { goBack } from '@/utils/navigation';
import { offersEnabled } from '@/services/offersSwitch';
import { cityOpen, type CityEntry as CityFollowUpCity } from '@/utils/cityFollowUp';
import { useCityFollowUp } from '@/hooks/useCityFollowUp';

/**
 * Étude de l'assemblée (plan 21/10, §6.3) — ACCUEIL de la tuile « Le Message de Bertoua ».
 *
 * <p>D-ETU-50 (JP 27/10, lève D-ETU-28 pour ces usages) : l'étude est GRATUITE — atteinte depuis
 * l'accueil par tout compte rattaché (`isAttachedAccount`, porté par `hasStudy`), sans abonnement
 * STUDY. Le contenu suit le rôle :
 * <ul>
 *   <li>DIRIGEANT de l'assemblée (`leader`, D-ETU-07) — séance en cours (*Reprendre*) ou
 *       *Commencer* : unité → leçon, leçons faites cochées, unité verrouillée si son prérequis
 *       n'est pas fini dans l'assemblée (D-ETU-19) ; une séance oubliée qui bloque l'ouverture est
 *       proposée à *Terminer* (D-ETU-22) ; séances passées (→ résultats) et avancement ;</li>
 *   <li>RÉPONDANT (`participant`, D-ETU-06) — séance en cours (*Répondre* / *Corriger*) ou « Aucune
 *       étude en cours » ; *Ma progression* (D-ETU-10) ;</li>
 *   <li>sans assemblée (niveaux au-dessus, LEADER, SECRETARIAT) — avancement des assemblées du
 *       périmètre (`/study/progress`, D-ETU-08), jamais le contenu des copies.</li>
 * </ul>
 *
 * <p>Avenant 05 (lot ETU11, JP 23/10) — une leçon en plusieurs séances : plages déjà traitées et
 * *Continuer* (D-ETU-38/39), bloc « À rattraper » (D-ETU-44/45), aperçu « questions 21 à 57 » et choix
 * de la question de départ (D-ETU-49).
 *
 * <p>Lot « pro-plan » (contrat 27/10 §9.3, §12.2) — entrée « Suivi de la ville » (`app/study/city`)
 * si `GET /study/localities` ∪ `GET /assembly/localities` est non vide (`hooks/useCityFollowUp`).
 *
 * <p>Lot « BER » (JP 29/10) : D-BER-01 sélecteur d'une assemblée dirigée (dernier choix retenu,
 * `services/studyLeaderUnit`) ; D-BER-02 piloter n'est gratuit que sur l'assemblée gratuite, ailleurs
 * Caleb (`canPilot` / `pilotLock` du SERVEUR, verrou neutre `CalebAssemblyLock`, jamais un toast).
 *
 * <p>Lot HIS (JP 30/11) : D-HIS-06 « Saisir mon historique » (pilote) ; D-HIS-08 séances historiques
 * marquées et supprimables par le pilote.
 *
 * <p>Chantier « hors-ligne total » (JP 07/12, lot OFF-1, contrat 07_12_2026/02 §7.4, §7.5, §7.11) — l'écran ne
 * fait PLUS AUCUN appel réseau bloquant (RG-HL-30) : il se rend depuis le PAQUET téléchargé (`useStudyPackage` :
 * état par assemblée + contenu toutes langues, D-HL-04) et les enregistrements locaux (`useStudyLocal`). Au focus,
 * `runSync('foreground')` (l'orchestrateur décide s'il télécharge). Sans paquet sur le téléphone :
 * `study.offline.noPackage`, jamais un spinner sans fin.
 * <ul>
 *   <li>D-HL-01 (JP 07/12) : « Choisir la leçon » pour un répondant — la séance n'est pas visible sans réseau ? Il
 *       choisit la leçon annoncée par son dirigeant (aucune verrouillée pour lui, RG-HL-26) ; sa copie est
 *       rattachée par le serveur à la séance de ce jour. « Mes séances sur ce téléphone » liste ses copies locales ;</li>
 *   <li>D-HL-08 (JP 07/12) : *Commencer* en ligne d'abord (`meetingDate` + `clientId`, délai court), sinon la
 *       séance naît sur le téléphone du pilote (même `clientId`, cas L21) ; une seule par leçon et par jour
 *       (D-HL-13) ;</li>
 *   <li>D-HL-07 (JP 07/12) : « Séances déclarées par les membres » — confirmer ou supprimer (en ligne seulement).</li>
 * </ul>
 */
export default function StudyHomeScreen() {
  const { t } = useLanguage();
  const { me, hasStudy } = useAuth();
  const userId = me?.id ?? null;
  // D-ETU-50 (JP 27/10) : `hasStudy` = compte rattaché (étude gratuite) ; `isAttachedAccount` gardé
  // pour un binaire dont le contexte serait antérieur.
  const active = hasStudy && isAttachedAccount(me);

  const pkg = useStudyPackage();
  const local = useStudyLocal();
  // D-HL-40 (b) (JP 08/12) : saisie annulée faute de place sur le téléphone → bandeau `errors.saveFailed` (10 s).
  const writeFailed = useStudyWriteFailed();
  const net = useNetworkStatus();
  const syncRun = useSyncRunState();
  const content = pkg.content;
  const assemblies = useMemo(() => pkg.state?.assemblies ?? [], [pkg.state]);

  // D-BER-01 (JP 29/10) : UNE assemblée dirigée à la fois.
  const [selected, setSelected] = useState<string | null>(null);
  const [remembered, setRemembered] = useState<string | null | undefined>(undefined);
  // D-ABO-21 / RG-ABO-22 (JP 27/10) : villes dont le compte est responsable (suivi de la ville) — jamais attendu.
  const { cities: localities } = useCityFollowUp();
  const [refreshing, setRefreshing] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  // D-ETU-35 (JP 23/10) : feuille « À lire avant la leçon » en attente de *Commencer*.
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  // D-HL-01 (JP 07/12) : feuille « Choisir la leçon » d'une assemblée.
  const [picking, setPicking] = useState<StudyOfflineAssembly | null>(null);

  // §7.11 : vue d'ensemble d'un compte sans assemblée — locale d'abord, revalidée en arrière-plan.
  const overview = useOfflineResource<StudyAssemblyOverview[]>(
    'study.overview',
    ({ timeout }) => getStudyProgressOverview(undefined, { timeout }),
    { enabled: active && !!pkg.state && assemblies.length === 0 },
  );

  // RG-BER-17 (JP 29/10) : dernier choix mémorisé pour le compte (lu une fois, sans bloquer le rendu).
  useEffect(() => {
    let alive = true;
    void readLeaderUnit(userId).then((v) => {
      if (alive) setRemembered(v);
    });
    return () => {
      alive = false;
    };
  }, [userId]);

  useFocusEffect(
    useCallback(() => {
      if (active) void runSync('foreground');
    }, [active]),
  );
  // D-ESS-01 (JP 30/11) : année offerte Caleb activée depuis le verrou de pilotage → état relu (`canPilot`).
  useEntitlementsChanged(() => {
    void runSync('manual');
  });

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await runSync('manual');
    } finally {
      setRefreshing(false);
    }
  };

  // D-BER-01 (JP 29/10) : assemblées dirigées (gratuite d'abord, puis par nom — RG-BER-16).
  const led = sortLed(assemblies.filter((a) => a.leader));
  const chosenId = led.some((a) => a.unitId === selected) ? selected : pickDefaultLed(led, remembered ?? null);
  const chosen = led.find((a) => a.unitId === chosenId) ?? null;
  const answering = assemblies.filter((a) => !a.leader);
  const anyParticipant = assemblies.some((a) => a.participant);

  /** D-BER-01 / RG-BER-17 (JP 29/10) : choix dans le sélecteur, retenu pour le compte. */
  const onSelect = (unitId: string) => {
    setSelected(unitId);
    void writeLeaderUnit(userId, unitId);
  };

  // RG-BER-18 (JP 29/10) — catalogue et séances de l'assemblée choisie, calculés SUR LE TÉLÉPHONE (§7.5.1) :
  // `assemblyCatalog` + couverture des séances locales du pilote (§7.5.5).
  const unitData: UnitData | null = useMemo(() => {
    if (!chosen || !content) return null;
    const overlay = localCoverage(chosen.unitId, pkg.stateSavedAt);
    const sessions = [...chosen.recentSessions];
    if (chosen.currentSession && !sessions.some((s) => s.id === chosen.currentSession!.id)) {
      sessions.unshift(chosen.currentSession);
    }
    return { unitId: chosen.unitId, catalog: assemblyCatalog(content, chosen, overlay), sessions };
    // `local` : la couverture locale change avec les séances du pilote.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen, content, pkg.stateSavedAt, local]);

  const openSession = (id: string) => router.push({ pathname: '/study/session/[id]', params: { id } });
  const openLocal = (clientId: string) => router.push({ pathname: '/study/local/[clientId]', params: { clientId } });

  /**
   * *Commencer* (D-ETU-07). D-ETU-35 (JP 23/10) : s'il y a quelque chose à lire — recommandations de
   * l'unité (première séance de l'unité dans l'assemblée seulement), de la leçon, aperçu des actions
   * des membres — la feuille « À lire avant la leçon » remplace la confirmation.
   */
  const onStart = async (unitId: string, u: StudyUnitForAssembly, lesson: StudyLesson) => {
    if (opening) return;
    const firstOfUnit = !u.unit.lessons.some((l) => u.doneChapterIds.includes(l.chapterId));
    // D-ETU-39 (JP 23/10) : séances déjà tenues sur cette leçon (plus récentes d'abord, §4.7).
    const past = pastOfLesson(unitData?.unitId === unitId ? unitData.sessions : [], lesson.chapterId);
    const next: Briefing = {
      unitId,
      lesson,
      unitNotes: firstOfUnit ? blankToNull(u.unit.leaderNotes) : null,
      lessonNotes: blankToNull(lesson.leaderNotes),
      memberActions: (lesson.memberActions ?? []).filter((a) => a && a.trim()),
      pastRanges: rangesOf(past, t),
      beginning: past.length > 0 ? past[past.length - 1].firstQuestionNumber || null : null,
      lessonDone: u.doneChapterIds.includes(lesson.chapterId),
    };
    const withPreview = topLevelOf(lesson).length > 0;
    if (withPreview || next.unitNotes || next.lessonNotes || next.memberActions.length > 0 || next.pastRanges.length > 0) {
      setBriefing(next);
      return;
    }
    const ok = await confirmDialog(
      t('study.home.startTitle'),
      t('study.home.startConfirm', { lesson: lessonLabelOf(t, lesson.number, lesson.title) }),
      t('study.home.start'),
    );
    if (ok) await doStart(unitId, lesson);
  };

  /**
   * D-HL-08 / D-HL-13 (JP 07/12, §7.5.2) — séance née sur le téléphone du pilote (sans réseau, ou réseau trop
   * lent), avec le `clientId` déjà tiré pour l'essai en ligne (cas L21 : le serveur reconnaît la même séance).
   */
  const startOffline = async (unitId: string, lessonId: string, clientId: string, start: string | null) => {
    const a = assemblies.find((x) => x.unitId === unitId);
    const found = lessonByChapter(content, lessonId);
    if (!a || !found || !content) {
      notify(t('study.tile.title'), t('study.offline.noPackage'));
      return;
    }
    const covered = coveredOf(content, a, localCoverage(unitId, pkg.stateSavedAt));
    const from = start ?? nextStartNumber(found.lesson, covered);
    if (!from) {
      notify(t('study.tile.title'), t('study.home.noCatalog'));
      return;
    }
    let res: Awaited<ReturnType<typeof startPilotSession>>;
    try {
      res = await startPilotSession({
        clientId,
        unitId,
        lesson: found.lesson,
        unit: found.unit,
        meetingDate: meetingDay(new Date()),
        startQuestionNumber: from,
        sessionId: null,
        unitName: a.unitName,
      });
    } catch (e) {
      // D-HL-40 (b) (JP 08/12) : disque plein → rien de créé ; l'écran reste ouvert et le dit.
      notify(t('study.tile.title'), isStudyDiskFull(e) ? t('errors.saveFailed') : t('offline.errors.generic'));
      return;
    }
    if (res === 'ALREADY_TODAY') return;
    openLocal(res.clientId);
  };

  /**
   * Ouverture ; sur STUDY_SESSION_ALREADY_OPEN, propose de *Terminer* l'oubliée (D-ETU-22).
   * RG-BER-23 (D-BER-02, JP 29/10) : un 403 HIERARCHIE_SUIVI relit l'état (verrou Caleb), jamais un toast.
   * D-HL (JP 07/12, §7.5.2) : séance du serveur en cours sans réseau → l'ouvrir ; séance locale du jour sur cette
   * leçon → l'ouvrir (une seule par jour) ; en ligne → `openStudySession` (+ `meetingDate`, `clientId`, délai
   * court) ; échec de TRANSPORT ou hors ligne → séance sur le téléphone, même `clientId`.
   */
  const doStart = async (unitId: string, lesson: StudyLesson, start?: string | null) => {
    if (opening) return;
    const a = assemblies.find((x) => x.unitId === unitId);
    const today = meetingDay(new Date());
    const offLesson = lessonByChapter(content, lesson.chapterId)?.lesson ?? null;
    if (a?.currentSession && !getNetworkSnapshot().online) {
      const cur = a.currentSession;
      const open = await confirmDialog(
        t('study.tile.title'),
        t('study.offline.alreadyOpenOffline', { lesson: lessonLabelOf(t, cur.lessonNumber, cur.lessonTitle) }),
        t('study.offline.openCurrent'),
      );
      if (open) openSession(cur.id);
      return;
    }
    const sameDay = offLesson
      ? local.pilots.find((p) => p.unitId === unitId && p.lessonKey === offLesson.lessonKey && p.meetingDate === today)
      : undefined;
    if (sameDay) {
      const open = await confirmDialog(t('study.tile.title'), t('study.offline.oneSessionPerDay'), t('study.offline.openCurrent'));
      if (open) openLocal(sameDay.clientId);
      return;
    }
    setOpening(lesson.chapterId);
    const clientId = newEventClientId();
    try {
      if (!getNetworkSnapshot().online) {
        await startOffline(unitId, lesson.chapterId, clientId, start ?? null);
        return;
      }
      try {
        const created = await openStudySession(unitId, lesson.chapterId, start, {
          meetingDate: today,
          clientId,
          timeout: DIRECT_WRITE_TIMEOUT_MS,
        });
        void runSync('manual');
        openSession(created.session.id);
      } catch (e: any) {
        if (isTransportFailure(e)) {
          await startOffline(unitId, lesson.chapterId, clientId, start ?? null);
          return;
        }
        if (hierarchyAccessDenied(e)) {
          void runSync('manual');
          return;
        }
        if (studyErrorCode(e) !== 'STUDY_SESSION_ALREADY_OPEN') {
          notify(t('study.tile.title'), studyErrorMessage(e, t));
          return;
        }
        try {
          // Contrat §4.3 : relire `/study/me` pour retrouver la séance qui bloque.
          const fresh = await getStudyMe();
          const current = fresh.assemblies.find((x) => x.unitId === unitId)?.currentSession;
          if (!current) {
            notify(t('study.tile.title'), studyErrorMessage(e, t));
            return;
          }
          const forgotten = lessonLabelOf(t, current.lessonNumber, current.lessonTitle);
          const finish = await confirmDialog(
            t('study.home.forgottenTitle'),
            t('study.home.forgottenBody', { lesson: forgotten }),
            t('study.home.finishAndStart'),
          );
          if (!finish) return;
          await finishStudySession(current.id);
          const created = await openStudySession(unitId, lesson.chapterId, start, { meetingDate: today, clientId });
          void runSync('manual');
          openSession(created.session.id);
        } catch (e2: any) {
          if (!hierarchyAccessDenied(e2)) notify(t('study.tile.title'), studyErrorMessage(e2, t));
          void runSync('manual');
        }
      }
    } finally {
      setOpening(null);
    }
  };

  /**
   * D-HL-01 (JP 07/12, §7.4) — le répondant choisit la leçon : copie locale (assemblée, leçon toutes langues, jour
   * de réunion), départ = première question non couverte de l'assemblée ; rouverte si elle existe déjà (RG-HL-37).
   */
  const onPickLesson = async (a: StudyOfflineAssembly, unit: StudyOfflineUnit, lesson: StudyOfflineLesson) => {
    setPicking(null);
    if (!content) return;
    const covered = coveredOf(content, a);
    try {
      const copy = await openLocalCopy({
        mode: 'OFFLINE',
        unitId: a.unitId,
        lesson,
        unit,
        meetingDate: meetingDay(new Date()),
        firstQuestionNumber: nextStartNumber(lesson, covered),
        sessionId: null,
        unitName: a.unitName,
      });
      if (copy.sessionId && copy.mode === 'SESSION') openSession(copy.sessionId);
      else openLocal(copy.clientId);
    } catch (e) {
      // D-HL-40 (b) (JP 08/12) : disque plein → `errors.saveFailed`, l'écran reste ouvert.
      notify(t('study.tile.title'), isStudyDiskFull(e) ? t('errors.saveFailed') : t('offline.errors.generic'));
    }
  };

  const noPackage = active && !pkg.state;

  return (
    <ScreenShell
      withTabBar={false}
      refreshControl={
        active ? <RefreshControl tintColor={colors.moss} refreshing={refreshing} onRefresh={onRefresh} /> : undefined
      }
    >
      <View style={styles.headerRow}>
        <Pressable onPress={() => goBack()} hitSlop={10} accessibilityLabel={t('common.back')}>
          <Ionicons name="chevron-back" size={22} color={colors.ink2} />
        </Pressable>
      </View>
      <Text style={styles.kicker}>{t('study.kicker')}</Text>
      <Text style={styles.title}>{t('study.tile.title')}</Text>
      {writeFailed ? <ErrorBanner message={t('errors.saveFailed')} /> : null}

      {!active ? (
        <Card variant="paper2" style={styles.empty}>
          <Ionicons name="lock-closed-outline" size={26} color={colors.ink3} />
          {/* D-ETU-50 (JP 27/10) : l'étude est gratuite — seul le rattachement manque ici. */}
          <Text style={styles.emptyText}>{t('study.home.joinRequired')}</Text>
          <Text style={styles.link} onPress={() => router.push('/(auth)/join')}>
            {t('study.home.join')}
          </Text>
        </Card>
      ) : noPackage ? (
        // RG-HL-30 : premier lancement de cette version sans réseau — un texte, jamais un spinner sans fin.
        <Card variant="paper2" style={styles.empty}>
          <Ionicons name="cloud-download-outline" size={26} color={colors.ink3} />
          <Text style={styles.emptyText}>{t('study.offline.noPackage')}</Text>
          {net.online && syncRun.running && (
            <View style={styles.inlineRow}>
              <ActivityIndicator size="small" color={colors.moss} />
              <Text style={styles.muted}>{t('study.offline.downloading')}</Text>
            </View>
          )}
        </Card>
      ) : null}
      {active && noPackage && (
        // Revue OFF-1 (JP 07/12) : sans paquet, ce qui est DÉJÀ sur le téléphone (brouillons migrés D-ETU-11, copies et
        // séances locales) reste ouvrable — rien n'est caché faute de téléchargement.
        <>
          <MyOfflineCopies copies={local.copies} onOpenSession={openSession} onOpenLocal={openLocal} />
          <LocalPilotList pilots={local.pilots} onOpenLocal={openLocal} />
        </>
      )}
      {!active || noPackage ? null : (
        <>
          {/* RG-BER-15 (JP 29/10) : sélecteur seulement pour un dirigeant d'au moins deux assemblées. */}
          {led.length >= 2 && <AssemblyPicker assemblies={led} selected={chosenId} onSelect={onSelect} />}

          {chosen && (
            <LeaderAssembly
              key={chosen.unitId}
              assembly={chosen}
              data={unitData}
              pilots={local.pilots.filter((p) => p.unitId === chosen.unitId)}
              online={net.online}
              opening={opening}
              onOpenSession={openSession}
              onOpenLocal={openLocal}
              onStart={(u, lesson) => void onStart(chosen.unitId, u, lesson)}
              onReload={() => void runSync('manual')}
            />
          )}

          {answering.map((a) => (
            <ParticipantSection
              key={a.unitId}
              assembly={a}
              showName={assemblies.length > 1}
              canPick={!!content && a.participant}
              copies={local.copies.filter((c) => c.unitId === a.unitId)}
              onOpenSession={openSession}
              onOpenLocal={openLocal}
              onPick={() => setPicking(a)}
            />
          ))}

          {/* Revue OFF-1 (JP 07/12) : copies d'aucune assemblée affichée (brouillon migré sans assemblée connue,
              assemblée quittée) — toujours visibles et ouvrables. */}
          <MyOfflineCopies
            copies={local.copies.filter((c) => !c.unitId || !assemblies.some((a) => a.unitId === c.unitId))}
            onOpenSession={openSession}
            onOpenLocal={openLocal}
          />

          {briefing && (
            <BriefingSheet
              briefing={briefing}
              onClose={() => setBriefing(null)}
              onConfirm={(start) => {
                const b = briefing;
                setBriefing(null);
                void doStart(b.unitId, b.lesson, start);
              }}
            />
          )}

          {picking && content && (
            <PickLessonSheet
              assembly={picking}
              content={content}
              onClose={() => setPicking(null)}
              onPick={(unit, lesson) => void onPickLesson(picking, unit, lesson)}
            />
          )}

          {anyParticipant && (
            <Button
              label={t('study.home.myProgress')}
              variant="ghost"
              fullWidth
              height={48}
              style={{ marginTop: 20 }}
              iconLeft={<Ionicons name="trending-up-outline" size={18} color={colors.moss} />}
              onPress={() => router.push({ pathname: '/study/progress', params: { mine: '1' } })}
            />
          )}

          {localities.length > 0 && <CityEntry localities={localities} />}

          {assemblies.length === 0 &&
            (overview.data ? (
              <Overview rows={overview.data} />
            ) : (
              <Card variant="paper2" style={styles.empty}>
                <Ionicons name="cloud-offline-outline" size={26} color={colors.ink3} />
                <Text style={styles.emptyText}>{overview.loading ? t('study.offline.downloading') : t('offline.onlineOnly')}</Text>
              </Card>
            ))}
        </>
      )}
    </ScreenShell>
  );
}

/**
 * D-HL-01 / RG-HL-26 (JP 07/12, §7.4) — « Choisir la leçon » : le catalogue de l'assemblée (une version par unité,
 * langue de l'assemblée d'abord), unité par unité, avec l'état de chaque leçon (faite, en cours, à faire) et la
 * « Leçon suivante » mise en avant. AUCUNE leçon n'est verrouillée pour un membre : il suit son dirigeant.
 */
function PickLessonSheet({
  assembly,
  content,
  onClose,
  onPick,
}: {
  assembly: StudyOfflineAssembly;
  content: StudyOfflineContent;
  onClose: () => void;
  onPick: (unit: StudyOfflineUnit, lesson: StudyOfflineLesson) => void;
}) {
  const { t } = useLanguage();
  const catalog = useMemo(() => assemblyCatalog(content, assembly), [content, assembly]);
  const covered = useMemo(() => coveredOf(content, assembly), [content, assembly]);
  const next = nextLessonOf(catalog.map((u) => ({ ...u, locked: false })));
  const resolve = (chapterId: string) => lessonByChapter(content, chapterId);
  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.modalCard}>
          <Text style={styles.modalTitle}>{t('study.offline.pickLesson')}</Text>
          <Text style={styles.modalHint}>{t('study.offline.pickLessonHint')}</Text>
          <ScrollView style={styles.modalScroll} contentContainerStyle={{ gap: 8, paddingBottom: 4 }}>
            {catalog.length === 0 && <Text style={styles.muted}>{t('study.home.noCatalog')}</Text>}
            {catalog.map((u) => (
              <View key={u.unit.moduleId} style={{ gap: 6 }}>
                <Text style={styles.startTitle}>{[u.unit.code, u.unit.name].filter(Boolean).join(' · ')}</Text>
                {u.unit.lessons.map((l) => {
                  const r = resolve(l.chapterId);
                  if (!r) return null;
                  const done = lessonDone(r.lesson, covered);
                  const started = !done && r.lesson.topLevelNumbers.some((n) => covered.has(`${r.lesson.lessonKey}#Q${n}`));
                  const isNext = next?.lesson.chapterId === l.chapterId;
                  return (
                    <Pressable
                      key={l.chapterId}
                      onPress={() => onPick(r.unit, r.lesson)}
                      style={({ pressed }) => [styles.lessonRow, isNext && styles.lessonRowNext, { opacity: pressed ? 0.85 : 1 }]}
                    >
                      <Ionicons
                        name={done ? 'checkmark-circle' : started ? 'time-outline' : 'ellipse-outline'}
                        size={20}
                        color={done || started ? colors.moss : colors.ink3}
                      />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.lessonTitle}>{lessonLabelOf(t, l.number, l.title)}</Text>
                        <Text style={[styles.statusText, (done || started || isNext) && styles.statusTextOn]}>
                          {isNext
                            ? t('study.offline.nextLesson')
                            : t(done ? 'study.home.lessonDone' : started ? 'study.home.lessonInProgress' : 'study.home.lessonTodo')}
                        </Text>
                      </View>
                      <Ionicons name="chevron-forward" size={18} color={colors.ink3} />
                    </Pressable>
                  );
                })}
              </View>
            ))}
          </ScrollView>
          <Button label={t('common.cancel')} variant="ghost" onPress={onClose} fullWidth height={44} style={{ marginTop: 12 }} />
        </View>
      </View>
    </Modal>
  );
}

/** État de synchronisation court d'un objet local (liste « sur ce téléphone »). */
function localSyncLabel(
  o: { server: LocalCopy['server']; changedAt: string; rejected: LocalCopy['rejected'] },
  t: (k: string, o?: any) => string,
): string {
  if (o.rejected) {
    const reason = offlineFailureReason({ status: 200, ...o.rejected }, t, 'answers' in o ? 'study.copy' : 'study.pilot');
    return t('study.offline.rejected', { reason });
  }
  return isLocalSynced(o) ? t('study.offline.synced') : t('study.offline.waiting');
}

/**
 * D-HL-01 / RG-HL-38 (JP 07/12, §7.4) — « Mes séances sur ce téléphone » : copies locales (30 jours, purge du
 * chargement) avec leçon, date de réunion, état de synchronisation et note du serveur quand elle est arrivée.
 */
function MyOfflineCopies({
  copies,
  onOpenSession,
  onOpenLocal,
}: {
  copies: LocalCopy[];
  onOpenSession: (id: string) => void;
  onOpenLocal: (clientId: string) => void;
}) {
  const { t, language } = useLanguage();
  const shown = copies
    .filter((c) => Object.keys(c.answers).length > 0 || c.mode === 'OFFLINE')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (shown.length === 0) return null;
  return (
    <>
      <Label style={styles.blockLabel}>{t('study.offline.myOfflineTitle')}</Label>
      {shown.map((c) => {
        // Revue OFF-1 (JP 07/12) : note du serveur seulement sur une séance corrigée (RG-HL-38, officialServerScore).
        const official = officialServerScore(c);
        const serverScore = official != null && official.maxScore != null;
        const sid = c.sessionId ?? c.server?.sessionId ?? null;
        // Une copie de séance du serveur (ou de rattrapage) se rouvre sur l'écran de séance ; une copie née sur
        // le téléphone, sur l'écran local.
        const onPress = () => (c.mode !== 'OFFLINE' && sid ? onOpenSession(sid) : onOpenLocal(c.clientId));
        return (
          <Pressable key={c.clientId} onPress={onPress} style={({ pressed }) => [styles.row, { opacity: pressed ? 0.9 : 1 }]}>
            <View style={styles.rowIcon}>
              <Ionicons name="phone-portrait-outline" size={18} color={colors.moss} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle} numberOfLines={2}>
                {lessonLabelOf(t, c.labels.lessonNumber, c.labels.lessonTitle || null)}
              </Text>
              <Text style={styles.rowMeta} numberOfLines={2}>
                {[
                  c.labels.moduleName,
                  c.meetingDate ? fmtIsoDay(c.meetingDate, t) : null,
                  localSyncLabel(c, t),
                  serverScore
                    ? t('study.score', { score: fmtPoints(official!.score, language), max: fmtPoints(official!.maxScore!, language) })
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.ink3} />
          </Pressable>
        );
      })}
    </>
  );
}

/** §7.5.1 — séances du pilote nées sur ce téléphone pour cette assemblée. */
function LocalPilotList({ pilots, onOpenLocal }: { pilots: LocalPilotSession[]; onOpenLocal: (clientId: string) => void }) {
  const { t } = useLanguage();
  if (pilots.length === 0) return null;
  const sorted = [...pilots].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <>
      <Label style={styles.blockLabel}>{t('study.offline.pilotTitle')}</Label>
      {sorted.map((p) => (
        <Pressable key={p.clientId} onPress={() => onOpenLocal(p.clientId)} style={({ pressed }) => [styles.row, { opacity: pressed ? 0.9 : 1 }]}>
          <View style={styles.rowIcon}>
            <Ionicons name="phone-portrait-outline" size={18} color={colors.moss} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.rowTitle} numberOfLines={2}>
              {lessonLabelOf(t, p.labels.lessonNumber, p.labels.lessonTitle || null)}
            </Text>
            <Text style={styles.rowMeta} numberOfLines={2}>
              {[
                fmtIsoDay(p.meetingDate, t),
                t(p.finishedAt ? 'study.offline.statusClosed' : p.correctionAt ? 'study.offline.statusCorrecting' : 'study.offline.statusAnswering'),
                localSyncLabel(p, t),
              ].join(' · ')}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.ink3} />
        </Pressable>
      ))}
    </>
  );
}

/**
 * D-HL-07 / RG-HL-13 (JP 07/12, §7.5.1) — « Séances déclarées par les membres » : confirmer ou supprimer, EN LIGNE
 * seulement (§7.10) ; ensuite l'état est retéléchargé.
 */
function UnconfirmedCard({ sessions, online }: { sessions: StudySessionSummary[]; online: boolean }) {
  const { t } = useLanguage();
  const [busy, setBusy] = useState<string | null>(null);
  if (sessions.length === 0) return null;
  const act = async (s: StudySessionSummary, kind: 'confirm' | 'delete') => {
    if (busy) return;
    if (kind === 'delete') {
      const ok = await confirmDialog(t('study.offline.delete'), t('study.offline.deleteConfirm'), t('study.offline.delete'), true);
      if (!ok) return;
    }
    setBusy(s.id);
    try {
      if (kind === 'confirm') await confirmOfflineStudySession(s.id);
      else await deleteOfflineStudySession(s.id);
      notify(t('study.tile.title'), t(kind === 'confirm' ? 'study.offline.confirmDone' : 'study.offline.deleted'));
      void runSync('manual');
    } catch (e: any) {
      if (!hierarchyAccessDenied(e)) {
        notify(t('study.tile.title'), isTransportFailure(e) ? t('offline.onlineOnlyHint') : studyErrorMessage(e, t));
      }
      void runSync('manual');
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card variant="tinted" style={styles.nextCard}>
      <Label style={{ color: colors.mossSoft }}>{t('study.offline.unconfirmedTitle')}</Label>
      <Text style={styles.rowMeta}>{t('study.offline.unconfirmedHint')}</Text>
      {!online && <Text style={styles.rowMeta}>{t('offline.onlineOnly')}</Text>}
      {sessions.map((s) => (
        <View key={s.id} style={styles.unconfirmedRow}>
          <View style={styles.titleRow}>
            <Text style={[styles.rowTitle, { flexShrink: 1 }]} numberOfLines={2}>
              {lessonLabelOf(t, s.lessonNumber, s.lessonTitle)}
            </Text>
            <Text style={styles.historicalPill}>{t('study.offline.unconfirmedBadge')}</Text>
          </View>
          <Text style={styles.rowMeta}>
            {[s.meetingDate ? fmtIsoDay(s.meetingDate, t) : fmtInstantDay(s.openedAt, t), t('study.offline.copies', { count: s.copyCount })].join(' · ')}
          </Text>
          <View style={styles.inlineRow}>
            <Button
              label={t('study.offline.confirm')}
              variant="soft"
              height={38}
              disabled={!online || !!busy}
              loading={busy === s.id}
              onPress={() => void act(s, 'confirm')}
            />
            <Button
              label={t('study.offline.delete')}
              variant="ghost"
              height={38}
              disabled={!online || !!busy}
              onPress={() => void act(s, 'delete')}
            />
          </View>
        </View>
      ))}
    </Card>
  );
}

/** RG-BER-18 (JP 29/10) — catalogue et séances de l'assemblée choisie. */
type UnitData = {
  unitId: string;
  catalog: StudyUnitForAssembly[];
  sessions: StudySessionSummary[];
};

/**
 * D-BER-02 / D-BER-07 (JP 29/10) — pilotage refusé sur cette assemblée (pas l'assemblée gratuite
 * du dirigeant, sans Caleb). Droit lu du SERVEUR (`pilotLock` / `canPilot`, absents = libre).
 */
function pilotLocked(a: StudyOfflineAssembly): boolean {
  // JP 29/12 (§10.4) : offres coupées, un `pilotLock` gardé d'avant est ignoré ; tout dirigeant conduit l'étude.
  return offersEnabled() && a.leader && (a.pilotLock != null || a.canPilot === false);
}

/** RG-BER-16 (JP 29/10) — assemblée gratuite d'abord, puis par nom. */
function sortLed(led: StudyOfflineAssembly[]): StudyOfflineAssembly[] {
  return [...led].sort((a, b) => {
    const fa = a.free ? 0 : 1;
    const fb = b.free ? 0 : 1;
    return fa !== fb ? fa - fb : a.unitName.localeCompare(b.unitName);
  });
}

/**
 * RG-BER-17 (JP 29/10) — choix par défaut : `wanted` (choix mémorisé) s'il est encore dirigé ; sinon
 * la première assemblée avec une séance en cours ; sinon la gratuite ; sinon la première.
 */
function pickDefaultLed(led: StudyOfflineAssembly[], wanted: string | null): string | null {
  if (led.length === 0) return null;
  if (wanted && led.some((a) => a.unitId === wanted)) return wanted;
  return (led.find((a) => a.currentSession) ?? led.find((a) => a.free) ?? led[0]).unitId;
}

type LessonStatus = 'done' | 'inProgress' | 'todo';

/**
 * RG-BER-19 (JP 29/10) — *faite* : `doneChapterIds` ; *en cours* : séance courante sur la leçon, ou
 * séance(s) TERMINEE sans que la leçon soit faite (plage partielle, D-ETU-38/42) — y compris la suite
 * annoncée par le serveur (`nextQuestionNumber` après le début, D-ETU-49) ; *à faire* sinon.
 */
function lessonStatusOf(
  u: StudyUnitForAssembly,
  l: StudyLesson,
  sessions: StudySessionSummary[],
  current: StudySessionSummary | null,
): LessonStatus {
  if (u.doneChapterIds.includes(l.chapterId)) return 'done';
  if (current?.chapterId === l.chapterId) return 'inProgress';
  if (pastOfLesson(sessions, l.chapterId).length > 0) return 'inProgress';
  const nextStart = defaultStartOf(l);
  return nextStart && nextStart !== topLevelOf(l)[0] ? 'inProgress' : 'todo';
}

/**
 * RG-BER-20 (JP 29/10) — leçon suivante : première leçon non faite, dans l'ordre du catalogue, du
 * premier module NON verrouillé (prérequis, D-ETU-19) qui en contient une.
 */
function nextLessonOf(catalog: StudyUnitForAssembly[]): { unit: StudyUnitForAssembly; lesson: StudyLesson } | null {
  for (const u of catalog) {
    if (u.locked) continue;
    const lesson = u.unit.lessons.find((l) => !u.doneChapterIds.includes(l.chapterId));
    if (lesson) return { unit: u, lesson };
  }
  return null;
}

/** D-ETU-35 (JP 23/10) — ce que le dirigeant lit avant *Commencer*. */
type Briefing = {
  unitId: string;
  lesson: StudyLesson;
  /** Seulement à la première séance de l'unité dans l'assemblée. */
  unitNotes: string | null;
  lessonNotes: string | null;
  memberActions: string[];
  /** D-ETU-39 (JP 23/10) : plages des séances terminées de cette leçon (« questions 1 à 20 »). */
  pastRanges: string[];
  /** D-ETU-39 : première question de la plus ancienne séance de la leçon (« Reprendre au début »). */
  beginning: string | null;
  /** D-ETU-42 : leçon faite dans l'assemblée — le défaut du serveur repart alors du début. */
  lessonDone: boolean;
};

type StartChoice = 'default' | 'beginning' | 'custom';

/** D-ETU-49 (JP 23/10) — numéros de premier niveau de la leçon (vide : backend antérieur à ETU11b). */
function topLevelOf(lesson: StudyLesson): string[] {
  return (lesson.topLevelNumbers ?? []).filter((n) => !!n);
}

/**
 * D-ETU-49 (JP 23/10) — départ par défaut de la prochaine séance : `nextQuestionNumber` du serveur,
 * sinon (leçon entièrement couverte ou numéro inconnu) la première question ; null sans numéros.
 */
function defaultStartOf(lesson: StudyLesson): string | null {
  const numbers = topLevelOf(lesson);
  if (numbers.length === 0) return null;
  const next = lesson.nextQuestionNumber;
  return next && numbers.includes(next) ? next : numbers[0];
}

/** D-ETU-49 (JP 23/10) — « questions 21 à 57 » à partir de `start`, ou « toute la leçon » au début. */
function previewRangeOf(lesson: StudyLesson, start: string | null, t: (k: string, o?: any) => string): string | null {
  const numbers = topLevelOf(lesson);
  if (numbers.length === 0 || !start) return null;
  return start === numbers[0]
    ? t('study.home.wholeLesson')
    : t('study.range', { first: start, last: numbers[numbers.length - 1] });
}

/** D-ETU-39 (JP 23/10) — séances TERMINEE d'une leçon dans l'assemblée, plus récentes d'abord. */
function pastOfLesson(sessions: StudySessionSummary[], chapterId: string): StudySessionSummary[] {
  return sessions.filter((s) => s.status === 'TERMINEE' && s.chapterId === chapterId);
}

/** D-ETU-38 (JP 23/10) — « questions 1 à 20 » d'une séance, si le serveur porte ses bornes. */
function rangeLabel(
  s: { firstQuestionNumber?: string | null; lastQuestionNumber?: string | null },
  t: (k: string, o?: any) => string,
): string | null {
  return s.firstQuestionNumber && s.lastQuestionNumber
    ? t('study.range', { first: s.firstQuestionNumber, last: s.lastQuestionNumber })
    : null;
}

/** Plages des séances passées, de la plus ancienne à la plus récente, sans doublon. */
function rangesOf(past: StudySessionSummary[], t: (k: string, o?: any) => string): string[] {
  const out: string[] = [];
  for (const s of [...past].reverse()) {
    const r = rangeLabel(s, t);
    if (r && !out.includes(r)) out.push(r);
  }
  return out;
}

function blankToNull(text: string | null | undefined): string | null {
  return text && text.trim() ? text : null;
}

/**
 * D-ETU-35 (JP 23/10) : « À lire avant la leçon » — recommandations de l'unité, puis de la leçon,
 * puis l'aperçu des actions des membres (texte brut, D-ETU-37) ; *Commencer* ouvre la séance.
 * D-ETU-39 (JP 23/10) : pour une leçon déjà commencée, plages traitées et point de départ.
 */
function BriefingSheet({
  briefing,
  onClose,
  onConfirm,
}: {
  briefing: Briefing;
  onClose: () => void;
  onConfirm: (startQuestionNumber: string | null) => void;
}) {
  const { t } = useLanguage();
  const label = lessonLabelOf(t, briefing.lesson.number, briefing.lesson.title);
  // D-ETU-49 (JP 23/10) : sélecteur sur les numéros de premier niveau, défaut = suite de la leçon.
  const numbers = topLevelOf(briefing.lesson);
  const defaultStart = defaultStartOf(briefing.lesson);
  const [picked, setPicked] = useState<string | null>(defaultStart);
  const [choice, setChoice] = useState<StartChoice>('default');
  const [custom, setCustom] = useState('');
  const resumed = briefing.pastRanges.length > 0;
  // Leçon faite : le défaut du serveur repart déjà du début — « Reprendre au début » ferait doublon.
  const showBeginning = resumed && !briefing.lessonDone && !!briefing.beginning;
  const preview = numbers.length > 0;
  // D-ETU-49 (JP 23/10) : avec l'aperçu, la question affichée et validée part TOUJOURS en
  // `startQuestionNumber` (contrôlée par le serveur) — sinon, après « Terminer l'oubliée » ou sur un
  // catalogue périmé, le serveur recalculerait D-ETU-39 et ouvrirait une autre plage que l'aperçu.
  // Repli sans `topLevelNumbers` : choix par défaut → `startQuestionNumber` omis (défaut du serveur).
  const start = preview
    ? picked
    : choice === 'beginning'
      ? briefing.beginning
      : choice === 'custom'
        ? custom.trim() || null
        : null;
  const ready = preview ? !!picked : choice !== 'custom' || !!custom.trim();
  const choices: { key: StartChoice; label: string }[] = [
    { key: 'default', label: briefing.lessonDone ? t('study.home.startDefaultRedo') : t('study.home.startDefault') },
    ...(showBeginning
      ? [{ key: 'beginning' as const, label: t('study.home.startBeginning', { number: briefing.beginning }) }]
      : []),
    { key: 'custom', label: t('study.home.startCustom') },
  ];
  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
        <View style={styles.modalCard}>
          <Text style={styles.modalTitle}>
            {/* Sans texte à lire (D-ETU-35), seuls la reprise (D-ETU-39) ou l'aperçu (D-ETU-49) ouvrent la feuille. */}
            {briefing.unitNotes || briefing.lessonNotes || briefing.memberActions.length > 0
              ? t('study.briefing.title')
              : t('study.home.startTitle')}
          </Text>
          <Text style={styles.modalHint}>{label}</Text>
          <ScrollView style={styles.modalScroll} contentContainerStyle={{ gap: 16, paddingBottom: 4 }}>
            <StudyNotesText title={t('study.briefing.unitNotes')} text={briefing.unitNotes} />
            <StudyNotesText title={t('study.briefing.lessonNotes')} text={briefing.lessonNotes} />
            <StudyMemberActions title={t('study.briefing.memberActions')} actions={briefing.memberActions} />
            {preview && (
              <View style={{ gap: 6 }}>
                <Text style={styles.startTitle}>{t('study.home.startPick')}</Text>
                <Text style={styles.previewRange}>
                  {t('study.home.sessionRange', { range: previewRangeOf(briefing.lesson, picked, t) })}
                </Text>
                {resumed && (
                  <Text style={styles.rowMeta}>{t('study.home.covered', { ranges: briefing.pastRanges.join(' · ') })}</Text>
                )}
                <Text style={styles.rowMeta}>
                  {defaultStart && defaultStart !== numbers[0]
                    ? t('study.home.startPickNext', { number: defaultStart })
                    : t('study.home.startPickFirst')}
                </Text>
                <View style={styles.chips}>
                  {numbers.map((n) => {
                    const selected = n === picked;
                    return (
                      <Pressable
                        key={n}
                        onPress={() => setPicked(n)}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: selected }}
                        accessibilityLabel={t('study.question.number', { number: n })}
                        style={({ pressed }) => [
                          styles.chip,
                          n === defaultStart && styles.chipDefault,
                          selected && styles.chipOn,
                          { opacity: pressed ? 0.85 : 1 },
                        ]}
                      >
                        <Text style={[styles.chipText, selected && styles.chipTextOn]}>{n}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}
            {!preview && resumed && (
              <View style={{ gap: 6 }}>
                <Text style={styles.startTitle}>{t('study.home.startFrom')}</Text>
                <Text style={styles.rowMeta}>{t('study.home.covered', { ranges: briefing.pastRanges.join(' · ') })}</Text>
                {choices.map((c) => {
                  const selected = choice === c.key;
                  return (
                    <Pressable
                      key={c.key}
                      onPress={() => setChoice(c.key)}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: selected }}
                      style={({ pressed }) => [styles.choiceRow, selected && styles.choiceRowOn, { opacity: pressed ? 0.85 : 1 }]}
                    >
                      <Ionicons
                        name={selected ? 'radio-button-on' : 'radio-button-off'}
                        size={18}
                        color={selected ? colors.moss : colors.ink3}
                      />
                      <Text style={styles.choiceText}>{c.label}</Text>
                    </Pressable>
                  );
                })}
                {choice === 'custom' && (
                  <Field
                    value={custom}
                    onChangeText={setCustom}
                    placeholder={t('study.home.startCustomPlaceholder')}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                )}
              </View>
            )}
          </ScrollView>
          <Text style={styles.modalFoot}>{t('study.home.startConfirm', { lesson: label })}</Text>
          <Button
            label={t('study.home.start')}
            onPress={() => onConfirm(start)}
            disabled={!ready}
            fullWidth
            height={48}
            style={{ marginTop: 14 }}
          />
          <Button label={t('common.cancel')} variant="ghost" onPress={onClose} fullWidth height={44} style={{ marginTop: 8 }} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function lessonLabelOf(t: (k: string, o?: any) => string, number: number, title: string | null) {
  return title ? t('study.lessonTitled', { number, title }) : t('study.lesson', { number });
}

function fmtInstantDay(iso: string | null, t: (k: string, o?: any) => string): string {
  return iso ? fmtIsoDay(toLocalDate(new Date(iso)), t) : '';
}

/**
 * D-BER-01 / RG-BER-15..17 (JP 29/10) — sélecteur d'assemblée d'un dirigeant de plusieurs
 * assemblées : rangée de pastilles, cadenas sur une assemblée sous verrou Caleb (`pilotLock`),
 * point « En cours » si une séance y est ouverte. Aucun prix ni mention de paiement (D-OFF-09).
 */
function AssemblyPicker({
  assemblies,
  selected,
  onSelect,
}: {
  assemblies: StudyOfflineAssembly[];
  selected: string | null;
  onSelect: (unitId: string) => void;
}) {
  const { t } = useLanguage();
  return (
    <View style={styles.pickerBlock}>
      <Label>{t('study.home.pickAssembly')}</Label>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pickerRow}>
        {assemblies.map((a) => {
          const on = a.unitId === selected;
          const locked = pilotLocked(a);
          const label = [
            a.unitName,
            locked ? t('study.home.lockedAssembly') : null,
            a.currentSession ? t('study.home.liveAssembly') : null,
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <Pressable
              key={a.unitId}
              onPress={() => onSelect(a.unitId)}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={label}
              style={({ pressed }) => [styles.pickChip, on && styles.pickChipOn, { opacity: pressed ? 0.85 : 1 }]}
            >
              {!!a.currentSession && <View style={[styles.pickLive, on && styles.pickLiveOn]} />}
              <Text style={[styles.pickText, on && styles.pickTextOn]} numberOfLines={1}>
                {a.unitName}
              </Text>
              {locked && <Ionicons name="lock-closed" size={13} color={on ? colors.parchment : colors.ink3} />}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** Carte « Séance en cours » (Reprendre / Répondre / Corriger). */
function CurrentCard({
  current,
  action,
  language,
  onPress,
}: {
  current: StudySessionSummary;
  action: string;
  language: StudyOfflineAssembly['language'];
  onPress: () => void;
}) {
  const { t } = useLanguage();
  return (
    <Card style={styles.currentCard} onPress={onPress}>
      <View style={styles.liveRow}>
        <View style={styles.liveDot} />
        <Text style={styles.liveText}>{t(`study.status.${current.status}`)}</Text>
      </View>
      <Text style={styles.currentTitle}>{lessonLabelOf(t, current.lessonNumber, current.lessonTitle)}</Text>
      <Text style={styles.currentSub}>{[current.moduleCode, current.moduleName].filter(Boolean).join(' · ')}</Text>
      {current.moduleLanguage && current.moduleLanguage !== language && (
        <View style={{ marginTop: 6 }}>
          <StudyLanguagePill language={current.moduleLanguage} />
        </View>
      )}
      <View style={styles.currentCta}>
        <Text style={styles.currentCtaText}>{action}</Text>
        <Ionicons name="chevron-forward" size={18} color={colors.white} />
      </View>
    </Card>
  );
}

/** D-ETU-44/45 (JP 23/10) — bloc « À rattraper » d'une assemblée. */
function CatchUpBlock({ catchUps, onOpenSession }: { catchUps: StudyCatchUp[]; onOpenSession: (id: string) => void }) {
  const { t } = useLanguage();
  if (catchUps.length === 0) return null;
  return (
    <>
      <Label style={styles.blockLabel}>{t('study.home.catchUpTitle')}</Label>
      <Text style={styles.muted}>{t('study.home.catchUpHint')}</Text>
      {catchUps.map((c) => (
        <CatchUpRow key={c.sessionId} item={c} onPress={() => onOpenSession(c.sessionId)} />
      ))}
    </>
  );
}

/**
 * D-BER-01 (JP 29/10) — l'assemblée DIRIGÉE choisie : séance en cours, « À rattraper », leçon
 * suivante, modules et leçons avec l'avancement DE CETTE assemblée (faite / en cours / à faire,
 * RG-BER-19), prérequis (D-ETU-19), historique des séances replié (RG-BER-24), avancement.
 *
 * <p>RG-BER-21 : séance en cours → aucune action *Commencer* (« Terminer et commencer », D-ETU-22,
 * reste le chemin d'une séance oubliée). RG-BER-22 (D-BER-02) : sous verrou Caleb, UN verrou neutre
 * (`CalebAssemblyLock`, texte `study.lock.pilotCaleb` + « En savoir plus » — aucun prix, bouton de
 * paiement ni champ de code) remplace toutes les actions *Commencer* ; statuts, historique et
 * *Reprendre* d'une séance déjà ouverte restent (correction et fin libres, D-BER-06).
 */
function LeaderAssembly({
  assembly,
  data,
  pilots,
  online,
  opening,
  onOpenSession,
  onOpenLocal,
  onStart,
  onReload,
}: {
  assembly: StudyOfflineAssembly;
  data: UnitData | null;
  /** D-HL-08 (JP 07/12) : séances du pilote nées sur ce téléphone pour cette assemblée. */
  pilots: LocalPilotSession[];
  online: boolean;
  opening: string | null;
  onOpenSession: (id: string) => void;
  onOpenLocal: (clientId: string) => void;
  onStart: (unit: StudyUnitForAssembly, lesson: StudyLesson) => void;
  /** D-HIS-08 (JP 30/11) : relecture après la suppression d'une séance historique. */
  onReload: () => void;
}) {
  const { t } = useLanguage();
  const [deleting, setDeleting] = useState<string | null>(null);
  const current = assembly.currentSession;
  const catchUps = assembly.catchUps ?? [];
  const locked = pilotLocked(assembly);
  const canStart = !locked && !current;
  const catalog = data?.catalog ?? [];
  const sessions = data?.sessions ?? [];
  const next = canStart ? nextLessonOf(catalog) : null;
  // Module ouvert : par défaut celui de la leçon suivante (ou de la séance en cours) ; `undefined`
  // tant que le dirigeant n'a rien replié / déplié.
  const [unitOpen, setUnitOpen] = useState<string | null | undefined>(undefined);
  const defaultOpen =
    next?.unit.unit.moduleId ??
    catalog.find((u) => u.unit.lessons.some((l) => l.chapterId === current?.chapterId))?.unit.moduleId ??
    null;
  const openModule = unitOpen === undefined ? defaultOpen : unitOpen;
  const [historyOpen, setHistoryOpen] = useState(false);
  const [allSessions, setAllSessions] = useState(false);
  // R-BER-05 (RG-BER-24, parité web) : l'historique compte et liste TOUTES les séances de
  // l'assemblée, séance en cours comprise, plus récentes d'abord (ouverture) — comme `pages/Study.tsx`.
  const past = [...sessions].sort((a, b) => new Date(b.openedAt).getTime() - new Date(a.openedAt).getTime());
  const shownPast = allSessions ? past : past.slice(0, 5);
  // R-BER-06 (RG-BER-20, parité web `lockedPrereq`) : nom de l'unité prérequise, lu dans le catalogue.
  const moduleName = (moduleId: string | null) => {
    const m = moduleId ? catalog.find((c) => c.unit.moduleId === moduleId) : undefined;
    return m ? [m.unit.code, m.unit.name].filter(Boolean).join(' · ') : null;
  };
  const nextStatus = next ? lessonStatusOf(next.unit, next.lesson, sessions, current) : null;

  /**
   * D-HIS-08 / RG-HIS-16 (JP 30/11) — supprimer une séance historique (pilote). 403 HIERARCHIE_SUIVI
   * → relecture (verrou Caleb), jamais un toast (RG-BER-23).
   */
  const onDeleteHistorical = async (s: StudySessionSummary) => {
    if (deleting) return;
    const ok = await confirmDialog(
      t('study.deleteHistorical'),
      t('study.deleteHistoricalConfirm', { lesson: lessonLabelOf(t, s.lessonNumber, s.lessonTitle) }),
      t('study.deleteHistorical'),
      true,
    );
    if (!ok) return;
    setDeleting(s.id);
    try {
      await deleteHistoricalStudySession(s.id);
      notify(t('study.tile.title'), t('study.historicalDeleted'));
    } catch (e: any) {
      if (!hierarchyAccessDenied(e)) notify(t('study.tile.title'), studyErrorMessage(e, t));
    } finally {
      setDeleting(null);
      onReload();
    }
  };

  return (
    <View style={styles.section}>
      <Label style={styles.sectionLabel}>{assembly.unitName}</Label>

      {current && (
        <CurrentCard
          current={current}
          action={t('study.home.resume')}
          language={assembly.language}
          onPress={() => onOpenSession(current.id)}
        />
      )}

      <CatchUpBlock catchUps={catchUps} onOpenSession={onOpenSession} />

      {/* D-HL-07 (JP 07/12) : séances déclarées hors ligne par des membres seuls, à confirmer par le dirigeant. */}
      <UnconfirmedCard sessions={assembly.unconfirmedSessions} online={online} />
      <LocalPilotList pilots={pilots} onOpenLocal={onOpenLocal} />

      {!data ? (
        // RG-HL-30 (JP 07/12) : contenu pas encore téléchargé — un texte, jamais un spinner sans fin.
        <Text style={styles.muted}>{t('study.offline.noPackage')}</Text>
      ) : (
        <>
          {locked && <CalebAssemblyLock compact body={t('study.lock.pilotCaleb')} />}

          {/* RG-BER-20 (JP 29/10) : bouton principal sur la leçon suivante. */}
          {next && (
            <Card variant="tinted" style={styles.nextCard}>
              <Label style={{ color: colors.mossSoft }}>{t('study.home.nextLesson')}</Label>
              <Text style={styles.nextTitle}>{lessonLabelOf(t, next.lesson.number, next.lesson.title)}</Text>
              <Text style={styles.rowMeta}>
                {[next.unit.unit.code, next.unit.unit.name, next.lesson.portion].filter(Boolean).join(' · ')}
              </Text>
              <Button
                label={nextStatus === 'inProgress' ? t('study.home.continue') : t('study.home.start')}
                onPress={() => onStart(next.unit, next.lesson)}
                loading={opening === next.lesson.chapterId}
                disabled={!!opening}
                fullWidth
                height={48}
                style={{ marginTop: 12 }}
              />
            </Card>
          )}

          <Label style={styles.blockLabel}>{t('study.home.modules')}</Label>
          {/* D-HIS-06 (JP 30/11) : saisie de l'historique — pilote seulement (sinon verrou Caleb ci-dessus). */}
          {!locked && catalog.length > 0 && (
            <Button
              label={t('study.backfill.open')}
              variant="ghost"
              fullWidth
              height={44}
              iconLeft={<Ionicons name="time-outline" size={18} color={colors.moss} />}
              onPress={() =>
                router.push({
                  pathname: '/study/history',
                  params: { unitId: assembly.unitId, lang: assembly.language },
                })
              }
            />
          )}
          {catalog.length === 0 ? (
            <Text style={styles.muted}>{t('study.home.noCatalog')}</Text>
          ) : (
            catalog.map((u) => {
              const open = openModule === u.unit.moduleId;
              const done = u.unit.lessons.filter((l) => u.doneChapterIds.includes(l.chapterId)).length;
              const prereq = moduleName(u.unit.prerequisiteModuleId);
              return (
                <View key={u.unit.moduleId} style={styles.unitBlock}>
                  <Pressable
                    onPress={() => setUnitOpen(open ? null : u.unit.moduleId)}
                    style={({ pressed }) => [styles.row, { opacity: pressed ? 0.9 : 1 }]}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: open }}
                  >
                    <View style={[styles.rowIcon, u.locked && styles.rowIconLocked]}>
                      <Ionicons name={u.locked ? 'lock-closed-outline' : 'school-outline'} size={19} color={u.locked ? colors.ink3 : colors.moss} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowTitle} numberOfLines={2}>
                        {[u.unit.code, u.unit.name].filter(Boolean).join(' · ')}
                      </Text>
                      {/* D-ETU-26 (JP 21/10) : version de l'autre langue, proposée faute de mieux — jamais bloquée. */}
                      {u.unit.language && u.unit.language !== assembly.language && (
                        <View style={styles.pillRow}>
                          <StudyLanguagePill language={u.unit.language} />
                        </View>
                      )}
                      <Text style={styles.rowMeta} numberOfLines={2}>
                        {u.locked
                          ? prereq
                            ? t('study.home.lockedPrereq', { module: prereq })
                            : t('study.home.locked')
                          : t('study.home.lessonsDone', { done, total: u.unit.lessons.length })}
                      </Text>
                    </View>
                    <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.ink3} />
                  </Pressable>
                  {open && (
                    <View style={styles.lessons}>
                      {!!u.unit.bookTitle && <Text style={styles.book}>{u.unit.bookTitle}</Text>}
                      {u.unit.lessons.map((l) => {
                        const status = lessonStatusOf(u, l, sessions, current);
                        const isDone = status === 'done';
                        // D-ETU-38/42 (JP 23/10) : leçon commencée, pas encore entièrement couverte.
                        const covered = isDone ? [] : rangesOf(pastOfLesson(sessions, l.chapterId), t);
                        // D-ETU-49 (JP 23/10) : suite de la leçon (« questions 21 à 57 ») avant *Commencer*.
                        const nextStart = isDone ? null : defaultStartOf(l);
                        const resumeAt = nextStart && nextStart !== topLevelOf(l)[0] ? nextStart : null;
                        const isNext = next?.lesson.chapterId === l.chapterId;
                        // RG-BER-20..22 : action secondaire seulement si l'on peut commencer et que le module est ouvert.
                        const actionable = canStart && !u.locked;
                        return (
                          <Pressable
                            key={l.chapterId}
                            disabled={!actionable || !!opening}
                            onPress={() => onStart(u, l)}
                            style={({ pressed }) => [
                              styles.lessonRow,
                              isNext && styles.lessonRowNext,
                              { opacity: u.locked ? 0.5 : pressed ? 0.85 : 1 },
                            ]}
                          >
                            <Ionicons
                              name={isDone ? 'checkmark-circle' : status === 'inProgress' ? 'time-outline' : 'ellipse-outline'}
                              size={20}
                              color={status === 'todo' ? colors.ink3 : colors.moss}
                            />
                            <View style={{ flex: 1 }}>
                              <Text style={styles.lessonTitle}>{lessonLabelOf(t, l.number, l.title)}</Text>
                              <Text style={[styles.statusText, status !== 'todo' && styles.statusTextOn]}>
                                {t(STATUS_KEYS[status])}
                              </Text>
                              {!!l.portion && <Text style={styles.rowMeta}>{l.portion}</Text>}
                              {covered.length > 0 && (
                                <Text style={styles.rowMeta}>{t('study.home.covered', { ranges: covered.join(' · ') })}</Text>
                              )}
                              {!!resumeAt && (
                                <Text style={styles.rowMeta}>
                                  {t('study.home.nextRange', { range: previewRangeOf(l, resumeAt, t) })}
                                </Text>
                              )}
                            </View>
                            {opening === l.chapterId ? (
                              <ActivityIndicator color={colors.moss} />
                            ) : actionable ? (
                              <Text style={styles.lessonAction}>
                                {isDone ? t('study.home.redo') : status === 'inProgress' ? t('study.home.continue') : t('study.home.start')}
                              </Text>
                            ) : null}
                          </Pressable>
                        );
                      })}
                    </View>
                  )}
                </View>
              );
            })
          )}

          {/* RG-BER-24 (JP 29/10) : historique replié par défaut, plus récentes d'abord. */}
          <Pressable
            onPress={() => setHistoryOpen((v) => !v)}
            accessibilityRole="button"
            accessibilityState={{ expanded: historyOpen }}
            style={({ pressed }) => [styles.historyToggle, { opacity: pressed ? 0.85 : 1 }]}
          >
            <Text style={styles.historyText}>{t('study.home.history', { count: past.length })}</Text>
            <Ionicons name={historyOpen ? 'chevron-up' : 'chevron-down'} size={18} color={colors.moss} />
          </Pressable>
          {historyOpen &&
            (past.length === 0 ? (
              <Text style={styles.muted}>{t('study.home.noSessions')}</Text>
            ) : (
              <>
                {shownPast.map((s) => {
                  // RG-ETU-08 / D-ETU-09 : aucun résultat ouvert pendant la CORRECTION (échange des téléphones).
                  const clickable = s.status !== 'CORRECTION';
                  // D-HIS-08 (JP 30/11) : séance saisie dans l'historique — supprimable par le pilote.
                  const historical = s.historical ?? false;
                  return (
                  <Pressable
                    key={s.id}
                    disabled={!clickable}
                    onPress={() => router.push({ pathname: '/study/results/[id]', params: { id: s.id } })}
                    style={({ pressed }) => [styles.row, { opacity: pressed ? 0.9 : 1 }]}
                  >
                    <View style={{ flex: 1 }}>
                      <View style={styles.titleRow}>
                        <Text style={[styles.rowTitle, { flexShrink: 1 }]} numberOfLines={1}>
                          {lessonLabelOf(t, s.lessonNumber, s.lessonTitle)}
                        </Text>
                        {s.moduleLanguage && s.moduleLanguage !== assembly.language && (
                          <StudyLanguagePill language={s.moduleLanguage} />
                        )}
                        {historical && <Text style={styles.historicalPill}>{t('study.historicalBadge')}</Text>}
                        {/* D-HL-07 (JP 07/12) : séance née d'une synchronisation hors ligne. */}
                        {(s.offline ?? false) && <Text style={styles.historicalPill}>{t('study.offline.offlineBadge')}</Text>}
                      </View>
                      <Text style={styles.rowMeta} numberOfLines={1}>
                        {[
                          s.moduleCode,
                          rangeLabel(s, t),
                          fmtInstantDay(s.finishedAt ?? s.openedAt, t),
                          t('study.home.copies', { count: s.copyCount }),
                          s.status !== 'TERMINEE' ? t(`study.status.${s.status}`) : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Text>
                    </View>
                    {historical && !locked && (
                      deleting === s.id ? (
                        <ActivityIndicator color={colors.moss} />
                      ) : (
                        <Pressable
                          onPress={() => void onDeleteHistorical(s)}
                          hitSlop={8}
                          accessibilityRole="button"
                          accessibilityLabel={t('study.deleteHistorical')}
                        >
                          <Ionicons name="trash-outline" size={18} color={colors.clay} />
                        </Pressable>
                      )
                    )}
                    {clickable && <Ionicons name="chevron-forward" size={18} color={colors.ink3} />}
                  </Pressable>
                  );
                })}
                {past.length > shownPast.length && (
                  <Text style={styles.link} onPress={() => setAllSessions(true)}>
                    {t('study.home.allSessions', { count: past.length })}
                  </Text>
                )}
              </>
            ))}
        </>
      )}

      <Button
        label={t('study.home.unitProgress')}
        variant="soft"
        fullWidth
        height={46}
        style={{ marginTop: 14 }}
        onPress={() =>
          router.push({ pathname: '/study/progress', params: { unitId: assembly.unitId, lang: assembly.language } })
        }
      />
    </View>
  );
}

const STATUS_KEYS: Record<LessonStatus, string> = {
  done: 'study.home.lessonDone',
  inProgress: 'study.home.lessonInProgress',
  todo: 'study.home.lessonTodo',
};

/**
 * RG-BER-25 (JP 29/10) — assemblée où l'appelant n'est que RÉPONDANT (D-ETU-06) : rendu inchangé —
 * séance en cours (*Répondre* / *Corriger*) ou « Aucune étude en cours », puis « À rattraper ».
 */
function ParticipantSection({
  assembly,
  showName,
  canPick,
  copies,
  onOpenSession,
  onOpenLocal,
  onPick,
}: {
  assembly: StudyOfflineAssembly;
  showName: boolean;
  /** D-HL-01 (JP 07/12) : contenu présent et appelant répondant de l'assemblée. */
  canPick: boolean;
  /** Copies locales de l'appelant dans cette assemblée. */
  copies: LocalCopy[];
  onOpenSession: (id: string) => void;
  onOpenLocal: (clientId: string) => void;
  onPick: () => void;
}) {
  const { t } = useLanguage();
  const current = assembly.currentSession;
  // D-ETU-44/45 (JP 23/10) : séances que l'appelant peut encore rattraper.
  const catchUps = assembly.catchUps ?? [];
  return (
    <View style={styles.section}>
      {showName && <Label style={styles.sectionLabel}>{assembly.unitName}</Label>}
      {current ? (
        <CurrentCard
          current={current}
          action={current.status === 'CORRECTION' ? t('study.home.correct') : t('study.home.answer')}
          language={assembly.language}
          onPress={() => onOpenSession(current.id)}
        />
      ) : catchUps.length === 0 ? (
        <Card variant="paper2" style={styles.empty}>
          <Ionicons name="book-outline" size={26} color={colors.ink3} />
          <Text style={styles.emptyTitle}>{t('study.home.noCurrent')}</Text>
          <Text style={styles.emptyText}>{t('study.home.noCurrentHint')}</Text>
        </Card>
      ) : null}
      <CatchUpBlock catchUps={catchUps} onOpenSession={onOpenSession} />
      {/* D-HL-01 (JP 07/12, §7.4) : toujours présent pour un répondant — la séance n'apparaît pas sans réseau. */}
      {canPick && (
        <Pressable onPress={onPick} style={({ pressed }) => [styles.row, { opacity: pressed ? 0.9 : 1 }]}>
          <View style={styles.rowIcon}>
            <Ionicons name="list-outline" size={19} color={colors.moss} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.rowTitle}>{t('study.offline.pickLesson')}</Text>
            <Text style={styles.rowMeta} numberOfLines={3}>
              {t('study.offline.pickLessonHint')}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.ink3} />
        </Pressable>
      )}
      <MyOfflineCopies copies={copies} onOpenSession={onOpenSession} onOpenLocal={onOpenLocal} />
    </View>
  );
}

/** D-ETU-44 (JP 23/10) — une séance à rattraper : leçon, plage, date ; ouvre l'écran de séance. */
function CatchUpRow({ item, onPress }: { item: StudyCatchUp; onPress: () => void }) {
  const { t } = useLanguage();
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.row, { opacity: pressed ? 0.9 : 1 }]}>
      <View style={styles.rowIcon}>
        <Ionicons name="home-outline" size={19} color={colors.moss} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.rowTitle} numberOfLines={2}>
          {lessonLabelOf(t, item.lessonNumber, item.lessonTitle ?? null)}
        </Text>
        <Text style={styles.rowMeta} numberOfLines={1}>
          {[item.moduleCode ?? item.moduleName, rangeLabel(item, t), fmtInstantDay(item.finishedAt, t)]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      </View>
      <Text style={styles.lessonAction}>{t('study.home.catchUpAction')}</Text>
    </Pressable>
  );
}

/**
 * Contrat 27/10 §9.3 — entrée « Suivi de la ville » : une ville → `?localityId=` directement ;
 * cadenas si aucune ville n'ouvre droit (`entitled`). Jamais de mention de paiement (D-ABO-13).
 */
function CityEntry({ localities }: { localities: CityFollowUpCity[] }) {
  const { t } = useLanguage();
  const locked = !localities.some(cityOpen);
  const only = localities.length === 1 ? localities[0] : null;
  return (
    <Pressable
      onPress={() =>
        router.push(only ? { pathname: '/study/city', params: { localityId: only.localityId } } : '/study/city')
      }
      accessibilityRole="button"
      style={({ pressed }) => [styles.row, { marginTop: 20, opacity: pressed ? 0.9 : 1 }]}
    >
      <View style={styles.rowIcon}>
        <Ionicons name="business-outline" size={18} color={colors.moss} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.rowTitle}>{t('study.city.entry')}</Text>
        <Text style={styles.rowMeta} numberOfLines={1}>
          {only ? only.localityName : t('study.city.cityCount', { count: localities.length })}
        </Text>
      </View>
      {locked && (
        <Ionicons name="lock-closed" size={16} color={colors.ink3} accessibilityLabel={t('study.city.lockedCity')} />
      )}
      <Ionicons name="chevron-forward" size={18} color={colors.ink3} />
    </Pressable>
  );
}

/** D-ETU-08 — vue d'ensemble des assemblées du périmètre (géographie), sans contenu de copie. */
function Overview({ rows }: { rows: StudyAssemblyOverview[] }) {
  const { t } = useLanguage();
  return (
    <View style={styles.section}>
      <Label style={styles.blockLabel}>{t('study.home.overviewTitle')}</Label>
      {rows.length === 0 ? (
        <Card variant="paper2" style={styles.empty}>
          <Ionicons name="map-outline" size={26} color={colors.ink3} />
          <Text style={styles.emptyText}>{t('study.home.overviewEmpty')}</Text>
        </Card>
      ) : (
        rows.map((r) => (
          <Pressable
            key={r.unitId}
            onPress={() => router.push({ pathname: '/study/progress', params: { unitId: r.unitId } })}
            style={({ pressed }) => [styles.row, { opacity: pressed ? 0.9 : 1 }]}
          >
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                {r.cityName ? `${r.unitName} · ${r.cityName}` : r.unitName}
              </Text>
              {r.modules.map((m) => (
                <View key={m.moduleId} style={styles.titleRow}>
                  <Text style={[styles.rowMeta, { flexShrink: 1 }]} numberOfLines={1}>
                    {[m.code ?? m.name, t('study.home.lessonsDone', { done: m.lessonsDone, total: m.totalLessons })].join(' · ')}
                  </Text>
                  {/* D-ETU-27 : la vue d'ensemble ne porte pas la langue de l'assemblée — on ne
                      marque que les unités faites dans plusieurs langues. */}
                  {studyLanguagesToMark(m.languages, null).map((l) => (
                    <StudyLanguagePill key={l} language={l} />
                  ))}
                </View>
              ))}
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.ink3} />
          </Pressable>
        ))
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center' },
  inlineRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  unconfirmedRow: { marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.hair, gap: 2 },
  kicker: {
    marginTop: 10,
    fontFamily: fonts.mono,
    fontSize: 11,
    color: colors.clay,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },
  title: { fontFamily: fonts.serif, fontSize: 28, color: colors.ink, letterSpacing: -0.4, marginTop: 4 },
  loadingBox: { marginTop: 40, alignItems: 'center' },
  section: { marginTop: 20, gap: 8 },
  sectionLabel: { color: colors.mossSoft },
  pickerBlock: { marginTop: 18, gap: 8 },
  pickerRow: { gap: 8, paddingRight: 8 },
  pickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: 240,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.hair,
    backgroundColor: colors.paper,
  },
  pickChipOn: { borderColor: colors.moss, backgroundColor: colors.moss },
  pickText: { flexShrink: 1, fontFamily: fonts.sans, fontSize: 14, color: colors.ink },
  pickTextOn: { color: colors.white, fontWeight: '600' },
  pickLive: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.earth },
  pickLiveOn: { backgroundColor: colors.parchment },
  nextCard: { marginTop: 14, paddingHorizontal: 16, paddingVertical: 14 },
  nextTitle: { marginTop: 6, fontFamily: fonts.serif, fontSize: 19, color: colors.ink, letterSpacing: -0.2 },
  lessonRowNext: { borderColor: colors.moss },
  statusText: { fontFamily: fonts.mono, fontSize: 10.5, color: colors.ink3, letterSpacing: 0.6, textTransform: 'uppercase', marginTop: 2 },
  statusTextOn: { color: colors.moss },
  historyToggle: { marginTop: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 6 },
  historyText: { fontFamily: fonts.sans, fontSize: 14, fontWeight: '600', color: colors.moss },
  blockLabel: { marginTop: 14 },
  muted: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3 },
  empty: { marginTop: 4, paddingHorizontal: 20, paddingVertical: 22, alignItems: 'center', gap: 8 },
  emptyTitle: { fontFamily: fonts.serif, fontSize: 18, color: colors.ink },
  emptyText: { fontFamily: fonts.sans, fontSize: 13.5, color: colors.ink2, lineHeight: 20, textAlign: 'center' },
  link: { fontFamily: fonts.sans, fontSize: 14, fontWeight: '600', color: colors.moss, marginTop: 4 },
  currentCard: { backgroundColor: colors.moss, paddingHorizontal: 18, paddingVertical: 16 },
  liveRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.earth },
  liveText: {
    fontFamily: fonts.mono,
    fontSize: 10.5,
    color: colors.parchment,
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  currentTitle: { marginTop: 8, fontFamily: fonts.serif, fontSize: 21, color: colors.white, letterSpacing: -0.2 },
  currentSub: { marginTop: 2, fontFamily: fonts.sans, fontSize: 12.5, color: colors.parchment },
  currentCta: { marginTop: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4 },
  currentCtaText: { fontFamily: fonts.sans, fontSize: 15, fontWeight: '600', color: colors.white },
  unitBlock: { gap: 6 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: radii.md,
    backgroundColor: colors.paper,
    borderWidth: 1,
    borderColor: colors.hair,
  },
  rowIcon: {
    width: 38,
    height: 38,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.mossTint,
  },
  rowIconLocked: { backgroundColor: colors.paper2 },
  rowTitle: { fontFamily: fonts.serif, fontSize: 16, color: colors.ink, letterSpacing: -0.1 },
  rowMeta: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, marginTop: 2 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  historicalPill: {
    fontFamily: fonts.mono,
    fontSize: 9.5,
    color: colors.moss,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 99,
    borderWidth: 1,
    borderColor: colors.moss,
    overflow: 'hidden',
  },
  pillRow: { flexDirection: 'row', marginTop: 4 },
  lessons: { marginLeft: 12, gap: 6 },
  book: { fontFamily: fonts.serif, fontStyle: 'italic', fontSize: 13.5, color: colors.ink2 },
  lessonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radii.sm,
    backgroundColor: colors.paper2,
    borderWidth: 1,
    borderColor: colors.hair,
  },
  lessonTitle: { fontFamily: fonts.sans, fontSize: 14, color: colors.ink },
  lessonAction: { fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.moss },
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
  modalHint: { marginTop: 4, marginBottom: 14, fontFamily: fonts.sans, fontSize: 13, color: colors.ink2, lineHeight: 19 },
  modalScroll: { flexGrow: 0, flexShrink: 1 },
  modalFoot: { marginTop: 14, fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, lineHeight: 18 },
  startTitle: { fontFamily: fonts.serif, fontSize: 16, color: colors.ink, letterSpacing: -0.1 },
  choiceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.hair,
    backgroundColor: colors.paper2,
  },
  choiceRowOn: { borderColor: colors.moss, backgroundColor: colors.mossTint },
  choiceText: { flex: 1, fontFamily: fonts.sans, fontSize: 14, color: colors.ink },
  previewRange: { fontFamily: fonts.mono, fontSize: 12.5, color: colors.moss, letterSpacing: 0.4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  chip: {
    minWidth: 44,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.hair,
    backgroundColor: colors.paper2,
    alignItems: 'center',
  },
  chipDefault: { borderColor: colors.mossSoft },
  chipOn: { borderColor: colors.moss, backgroundColor: colors.moss },
  chipText: { fontFamily: fonts.mono, fontSize: 12.5, color: colors.ink2 },
  chipTextOn: { color: colors.white },
});
