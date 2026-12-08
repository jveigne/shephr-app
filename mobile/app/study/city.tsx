import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator, RefreshControl, ScrollView } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Label from '@/components/Label';
import Chip from '@/components/Chip';
import Button from '@/components/Button';
import SelectField from '@/components/SelectField';
import ErrorBanner from '@/components/ErrorBanner';
import StudyCityLock from '@/components/StudyCityLock';
import TeachingCityProgress from '@/components/TeachingCityProgress';
import EventPeriodPicker from '@/components/EventPeriodPicker';
import EventStatsDrill from '@/components/EventStatsDrill';
import { colors, fonts, radii } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import {
  getLocalityMeetingStats,
  getStudyLocalityOverview,
  getStudyLocalityStats,
  listLocalityMeetings,
  listStudyLocalityMembers,
  listTeachingCourses,
  studyErrorMessage,
  type StudyLocalityMember,
  type StudyLocalityModule,
  type StudyLocalityOverview,
  type StudyLocalityStats,
  type StudyMemberStatus,
  type StudyMissedLesson,
  type TeachingCourseSummary,
  type UnitMeetingStats,
} from '@/services/assemblyApi';
import { cityJournalAccessDenied, studyCityAccessDenied } from '@/services/entitlementsApi';
import { useEntitlementsChanged } from '@/hooks/useEntitlementsChanged';
import {
  PERIODICITIES,
  buildConsolidatedJournalHtml,
  currentPeriod,
  isFuturePeriod,
  journalFileName,
  periodLabel,
  periodRange as journalRange,
  shiftPeriod as shiftJournalPeriod,
  type Period as JournalPeriod,
} from '@/utils/assemblyJournal';
import { aggregate, averageAttendance, daysBetween, isAlert } from '@/utils/assemblyHierarchyStats';
import { defaultPeriod, periodBounds, type Period as EventPeriod } from '@/utils/events';
import { printAndSharePdf } from '@/utils/pdfShare';
import { notify } from '@/utils/dialogs';
import { fmtPoints, toLocalDate } from '@/utils/format';
import { fmtIsoDay } from '@/utils/meetingReport';
import { goBack } from '@/utils/navigation';
import { type CityEntry } from '@/utils/cityFollowUp';
import { isTransportFailure, useNetworkStatus } from '@/services/offline/network';
import { useCityFollowUp } from '@/hooks/useCityFollowUp';
import { useOfflineResource } from '@/services/offline/useOfflineResource';
import { TEACHING_COURSES, TEACHING_COURSES_MAX_AGE } from '@/services/offline/teachingLocal';
import {
  LEAD_AGE_MID,
  cityLocked,
  leadCityResource,
  markCityLocked,
  useLeadLocks,
  useLeadOfflineLine,
  useLeadResource,
} from '@/services/offline/leadCache';

/**
 * RG-HL-30 / §7.10 (JP 07/12, lot OFF-1) — le suivi de la ville reste EN LIGNE seulement : sans réseau (ou réseau trop
 * lent), « Disponible avec du réseau » plutôt qu'une erreur technique.
 */
function cityErrorMessage(e: unknown, t: (k: string, o?: any) => string): string {
  return isTransportFailure(e) ? t('offline.onlineOnly') : studyErrorMessage(e, t);
}

/**
 * D-HL-37 (JP 08/12, lot OFF-6) : le tirer-pour-rafraîchir (`reloadKey`) relit la vue gardée sans la démonter — la
 * donnée affichée reste à l'écran pendant la relecture. Sans réseau, rien n'est demandé.
 */
function useReloadOn(reloadKey: number, refresh: () => Promise<void>, online: boolean): void {
  const seen = useRef(reloadKey);
  useEffect(() => {
    if (reloadKey === seen.current) return;
    seen.current = reloadKey;
    if (online) void refresh();
  }, [reloadKey, refresh, online]);
}

/** Jour local (`YYYY-MM-DD`) d'une donnée gardée ; aujourd'hui à défaut. */
function dayOf(savedAt: string | null): string {
  const d = savedAt ? new Date(savedAt) : null;
  return toLocalDate(d && !Number.isNaN(d.getTime()) ? d : new Date());
}

type StudyTab = 'overview' | 'members' | 'stats';
type Tab = StudyTab | 'journal' | 'events' | 'teaching';
const TABS: Tab[] = ['overview', 'members', 'stats', 'journal', 'events', 'teaching'];
const STUDY_TABS: readonly Tab[] = ['overview', 'members', 'stats'];
type Period = 'year' | 'last12' | 'lastYear';
type Translate = (k: string, o?: any) => string;

/**
 * SUIVI DE LA VILLE — lot « pro-plan » (plan 27/10 §7.4, contrat 27/10 §7, §9, §12.2), étendu au
 * Journal de la ville et aux Évènements (offre Néhémie, M-01 levée — D-OFF-03 / D-OFF-05 / D-OFF-12,
 * JP 28/10). Axe GÉOGRAPHIQUE uniquement (`getAllVisibleLocalityIds`), jamais la chaîne Caleb.
 *
 * <p>D-ETU-53 (JP 27/10) : en LECTURE seule, pour les responsables de la ville (D-ABO-21 : dirigeant
 * de ville, SENIOR, COORDINATEUR, LEADER, SECRETARIAT, superAdmin) — `GET /study/localities` et
 * `GET /assembly/localities` le disent : `[]` pour un membre ou un dirigeant d'unité (RG-ABO-22),
 * l'écran n'affiche alors que « aucune ville ».
 * <ul>
 *   <li>sélecteur de ville quand il y en a plusieurs, cadenas sur une ville qui n'ouvre ni l'étude
 *       ni le journal (§9.3) ;</li>
 *   <li>onglets « Le Message de Bertoua » Assemblées (avancement assemblée × leçon, D-ETU-42) ·
 *       Membres (enseignés / non enseignés / leçons manquées, filtre par assemblée) · Statistiques
 *       (période, mois) — ville présente dans `/study/localities` ; filtre d'unité d'étude partagé ;</li>
 *   <li>onglet Journal (`JOURNAL`, D-OFF-05, JP 28/10) — ville présente dans `/assembly/localities`
 *       et module ASSEMBLY accessible : statistiques des CR par assemblée et journal PDF « Ville de
 *       {ville} », SANS AUCUN NOM de personne (`attendeeCount`) ;</li>
 *   <li>onglet Évènements (`EVENEMENTS_SUIVI`, D-OFF-12, JP 28/10) — module EVENTS accessible :
 *       `EventStatsDrill` ancré sur la ville ; le total de la ville est gratuit, la ventilation par
 *       assemblée arrive `children = null` + `childrenLocked` sans l'offre (verrou à sa place) ;</li>
 *   <li>onglet Enseignement (`ENSEIGNEMENT_SUIVI`, D-FIN-08, JP 06/11) — ville présente dans `/teaching/localities`, ministère
 *       qui a du contenu (`/courses` non vide) : avancement cumulé, membres nommés, axe GÉOGRAPHIE.</li>
 * </ul>
 * CHAQUE ONGLET DÉCIDE SELON SON PROPRE CODE (JP 28/10) : une ville `entitled = false` pour l'étude
 * (ou un 403 `ETUDE_SUIVI`) ne verrouille que les trois onglets Bertoua ; Journal et Évènements
 * restent ouverts avec leurs propres verrous (un accord de ministère peut ne couvrir qu'un code).
 * D-ETU-55 : aucune donnée de réponse n'arrive ici, seulement des notes calculées par le serveur.
 * Verrous = `StudyCityLock` (offre Néhémie, texte neutre D-OFF-09, seul lien « En savoir plus »
 * D-OFF-11 ; depuis D-ESS-16, JP 30/11, bouton « Activer l'offre Néhémie pour 1 an » de la ville
 * quand le serveur dit l'essai disponible), jamais un toast, sans aucun paiement (RG-ABO-24, D-ABO-13). Pas d'export Bertoua sur
 * l'app (§12.2) ; le journal PDF de la ville réutilise le générateur consolidé de la Hiérarchie.
 * Pas de react-query : useState + useFocusEffect.
 *
 * <p>D-HL-37 / D-HL-38 (JP 08/12, lot OFF-6, contrat 07_12_2026/06 §5) — LOCAL D'ABORD : la liste des villes vient de
 * `lead.home.cities` (préchargée par `lead.pack`) ; les vues Assemblées / Membres / Statistiques / Journal déjà
 * consultées sont gardées (`lead.city.{id}.*`, index LRU `lead.stats-idx`) et s'affichent avec « Données du … », jamais
 * recalculées. Un verrou Néhémie reçu (403 ETUDE_SUIVI / JOURNAL) est mémorisé dans `lead.locks` et retire aussitôt
 * les vues gardées de la ville : hors ligne, une ville verrouillée montre le VERROU, jamais un contenu gardé. Évènements
 * et Enseignement restent en ligne (non couverts par le contrat) ; le journal PDF aussi.
 */
export default function StudyCityScreen() {
  const params = useLocalSearchParams<{ localityId?: string }>();
  const wanted = typeof params.localityId === 'string' && params.localityId ? params.localityId : null;
  const { t } = useLanguage();
  const { hasAssembly, hasEvents } = useAuth();
  const { online } = useNetworkStatus();
  const locks = useLeadLocks();
  const follow = useCityFollowUp();
  const localities: CityEntry[] | null = follow.known ? follow.cities : follow.loading ? null : [];
  // Une panne de relecture garde la liste connue (« Données du … » hors ligne) ; sans liste, on dit pourquoi.
  const listError = follow.error && !follow.known ? cityErrorMessage(follow.error, t) : null;
  const listLine = useLeadOfflineLine(follow.known ? { data: follow.cities, savedAt: follow.savedAt } : null);
  // Ville choisie par la personne (ou demandée par le lien) ; absente de la liste → la première.
  const [pickedId, setLocalityId] = useState<string | null>(wanted);
  const localityId =
    localities && pickedId && localities.some((l) => l.localityId === pickedId)
      ? pickedId
      : (localities?.[0]?.localityId ?? pickedId);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<Tab>('overview');
  const [moduleId, setModuleId] = useState<string | null>(null);
  // Remonté par un onglet Bertoua sur 403 ETUDE_SUIVI : le verrou remplace les trois onglets Bertoua
  // (§9.1) — jamais Journal ni Évènements, qui ont leur propre code.
  // `listAt` : date de la liste au moment du refus — une liste relue depuis qui dit la ville `entitled` lève le verrou.
  const [denied, setDenied] = useState<{ forId: string; listAt: string | null } | null>(null);
  // Périodes du Journal et des Évènements, gardées au tirer-pour-rafraîchir et au changement de ville.
  // D-FIN-02 (JP 06/11) : un ministère sans contenu n'a pas d'onglet Enseignement.
  // D-HL-37 : liste des cours lue sous son nom exact (`teaching.courses`, lot OFF-5), en lecture seule.
  const coursesRes = useOfflineResource<TeachingCourseSummary[]>(
    TEACHING_COURSES,
    () => listTeachingCourses(),
    { maxAgeMs: TEACHING_COURSES_MAX_AGE, revalidateOnFocus: false },
  );
  const courses = Array.isArray(coursesRes.data) ? coursesRes.data : [];
  const [journalPeriod, setJournalPeriod] = useState<JournalPeriod>(() => currentPeriod('month'));
  const [eventPeriod, setEventPeriod] = useState<EventPeriod>(() => defaultPeriod('year'));
  // Incrémenté par le tirer-pour-rafraîchir : les onglets rechargent.
  const [reloadKey, setReloadKey] = useState(0);
  // Ville affichée, lue par les rappels asynchrones (verrou d'une réponse tardive, rechargement au focus).
  const localityRef = useRef<string | null>(wanted);
  useEffect(() => {
    localityRef.current = localityId;
  }, [localityId]);

  // La liste se relit d'elle-même au retour sur l'écran (`useCityFollowUp`, local d'abord).
  const loadLocalities = follow.reload;

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled([loadLocalities(), coursesRes.refresh()]);
      setDenied(null);
      setReloadKey((k) => k + 1);
    } finally {
      setRefreshing(false);
    }
  };

  // D-ESS-16 (JP 30/11, avenant 02 §8.1) : année offerte Néhémie activée depuis un verrou de la ville →
  // listes relues, verrou Bertoua levé et onglets remontés (`reloadKey`) — déverrouillage sans relancer
  // l'app. S'il reste un 403, le verrou revient.
  useEntitlementsChanged(() => {
    void loadLocalities().then(() => {
      setDenied(null);
      setReloadKey((k) => k + 1);
    });
  });

  const selected = localities?.find((l) => l.localityId === localityId) ?? null;

  // Un 403 ne verrouille que la ville qui l'a demandé : la réponse tardive d'une ville quittée
  // (StudyContent démonté) ne verrouille pas la ville nouvellement choisie (revue 27/10).
  const listAt = follow.savedAt;
  const onDenied = useCallback(
    (forId: string) => {
      if (forId === localityRef.current) setDenied({ forId, listAt });
    },
    [listAt],
  );

  const pickLocality = (id: string) => {
    if (id === localityId) return;
    localityRef.current = id;
    setLocalityId(id);
    setModuleId(null);
    setDenied(null);
  };

  // Onglets de la ville (comme le web) : Bertoua si elle est dans `/study/localities`, Journal si
  // elle est dans `/assembly/localities` (module ASSEMBLY), Évènements si le module EVENTS est
  // accessible. L'onglet choisi absent pour cette ville → le premier disponible.
  const available = TABS.filter((k) =>
    STUDY_TABS.includes(k)
      ? selected?.studyEntitled != null
      : k === 'journal'
        ? hasAssembly && selected?.journalEntitled != null
        : k === 'teaching'
          ? selected?.teachingEntitled != null && courses.length > 0
          : hasEvents,
  );
  const shownTab: Tab | null = available.includes(tab) ? tab : (available[0] ?? null);
  const isStudyTab = shownTab != null && STUDY_TABS.includes(shownTab);

  // §9.3 : cadenas Bertoua sans attendre le 403 quand la liste dit déjà que la ville n'ouvre pas droit.
  // Revue 27/10 : un verrou posé par un 403 ETUDE_SUIVI ne survit pas à une liste relue qui dit désormais la ville
  // `entitled` (renouvellement fait sur le web entre-temps) — le contenu est relu ; s'il répond encore 403, il revient.
  const deniedNow =
    denied != null &&
    denied.forId === localityId &&
    !(selected?.studyEntitled === true && denied.listAt !== follow.savedAt);
  // D-HL-38 (JP 08/12) : hors ligne, un verrou mémorisé l'emporte (jamais un contenu gardé) ; en ligne, la vue est
  // relue et le serveur tranche (les vues de la ville ont été retirées au verrou, rien de gardé ne s'ouvre).
  const studyLocked =
    deniedNow || selected?.studyEntitled === false || (!online && cityLocked(locks, selected?.localityId, 'study'));
  // Hors ligne, la mémoire des verrous n'est pas encore relue : rien ne s'affiche (ni verrou ni contenu).
  const locksPending = !online && locks === null;

  const tabLabel = (k: Tab) => t(`study.city.tabs.${k}`);
  const kicker = isStudyTab ? t('study.tile.title') : shownTab ? tabLabel(shownTab) : t('study.city.entry');

  return (
    <ScreenShell
      withTabBar={false}
      refreshControl={<RefreshControl tintColor={colors.moss} refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <View style={styles.headerRow}>
        <Pressable onPress={() => goBack()} hitSlop={10} accessibilityLabel={t('common.back')}>
          <Ionicons name="chevron-back" size={22} color={colors.ink2} />
        </Pressable>
      </View>
      <Text style={styles.kicker}>{kicker}</Text>
      <Text style={styles.title}>{selected ? t('study.city.titleOf', { city: selected.localityName }) : t('study.city.title')}</Text>

      {!!listError && <ErrorBanner message={listError} onRetry={loadLocalities} />}
      {!!listLine && <Text style={styles.muted}>{listLine}</Text>}

      {localities === null ? (
        <View style={styles.loadingBox}>
          <ActivityIndicator color={colors.moss} />
        </View>
      ) : localities.length === 0 ? (
        !listError && (
          <Card variant="paper2" style={styles.empty}>
            <Ionicons name="business-outline" size={26} color={colors.ink3} />
            <Text style={styles.emptyText}>{t('study.city.noCity')}</Text>
          </Card>
        )
      ) : (
        <>
          {localities.length > 1 && (
            <View style={styles.chips}>
              {localities.map((l) => (
                <Chip
                  key={l.localityId}
                  label={l.localityName}
                  selected={l.localityId === localityId}
                  onPress={() => pickLocality(l.localityId)}
                  iconLeft={
                    // Cadenas seulement si la ville n'ouvre ni l'étude ni le journal (comme le web).
                    l.studyEntitled || l.journalEntitled || l.teachingEntitled ? undefined : (
                      <Ionicons
                        name="lock-closed"
                        size={12}
                        color={l.localityId === localityId ? colors.white : colors.ink3}
                        accessibilityLabel={t('study.city.lockedCity')}
                      />
                    )
                  }
                />
              ))}
            </View>
          )}

          {/* Plan FIN §5.3 bis (JP 06/11) : la tuile Membres quitte l'accueil ; ici, l'annuaire s'ouvre
              filtré sur la ville. Hors de tout verrou : il ne relève d'aucun code de droit tant que
              JP n'a pas tranché son tarif (§10 du plan, recommandation : gratuit). */}
          {selected && (
            <Card
              variant="paper2"
              style={styles.membersLink}
              onPress={() =>
                router.push({
                  pathname: '/membres',
                  params: { cityId: selected.localityId, cityName: selected.localityName },
                })
              }
            >
              <Ionicons name="people-outline" size={18} color={colors.mossDeep} />
              <Text style={styles.membersLinkText} numberOfLines={1}>
                {t('study.city.membersLink', { city: selected.localityName })}
              </Text>
              <Ionicons name="chevron-forward" size={16} color={colors.ink3} />
            </Card>
          )}

          {selected && available.length > 1 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.tabsScroll}
              contentContainerStyle={styles.tabs}
            >
              {available.map((k) => {
                const on = k === shownTab;
                return (
                  <Pressable
                    key={k}
                    onPress={() => setTab(k)}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: on }}
                    style={[styles.tab, on && styles.tabOn]}
                  >
                    <Text style={[styles.tabText, on && styles.tabTextOn]}>{tabLabel(k)}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}

          {selected &&
            shownTab &&
            !locksPending &&
            (isStudyTab ? (
              studyLocked ? (
                <StudyCityLock localityId={selected.localityId} />
              ) : (
                <StudyContent
                  key={selected.localityId}
                  reloadKey={reloadKey}
                  localityId={selected.localityId}
                  tab={shownTab as StudyTab}
                  moduleId={moduleId}
                  onModule={setModuleId}
                  onDenied={onDenied}
                />
              )
            ) : shownTab === 'journal' ? (
              <JournalTab
                key={selected.localityId}
                reloadKey={reloadKey}
                city={selected}
                period={journalPeriod}
                onPeriod={setJournalPeriod}
              />
            ) : shownTab === 'teaching' ? (
              <TeachingCityProgress
                key={`${selected.localityId}:${reloadKey}`}
                localityId={selected.localityId}
                entitled={selected.teachingEntitled === true}
                courses={courses}
              />
            ) : (
              <View style={styles.block}>
                <EventPeriodPicker value={eventPeriod} onChange={setEventPeriod} />
                {(() => {
                  const bounds = periodBounds(eventPeriod);
                  return bounds ? (
                    <EventStatsDrill
                      // Changer de ville remonte la descente (fil d'Ariane repart de la ville).
                      key={selected.localityId}
                      from={bounds.from}
                      to={bounds.to}
                      refreshKey={reloadKey}
                      root={{ level: 'LOCALITY', id: selected.localityId }}
                    />
                  ) : null;
                })()}
              </View>
            ))}
        </>
      )}
    </ScreenShell>
  );
}

/** Contenu Bertoua d'une ville ouvrant droit : filtre d'unité et données de l'onglet. */
function StudyContent({
  localityId,
  reloadKey,
  tab,
  moduleId,
  onModule,
  onDenied,
}: {
  localityId: string;
  reloadKey: number;
  tab: StudyTab;
  moduleId: string | null;
  onModule: (id: string | null) => void;
  onDenied: (localityId: string) => void;
}) {
  const { t } = useLanguage();
  const { online } = useNetworkStatus();
  // Démonté (ville quittée, rafraîchissement) : ses requêtes en vol ne remontent plus de verrou.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const deny = useCallback(() => {
    if (alive.current) onDenied(localityId);
  }, [localityId, onDenied]);
  // La vue Assemblées est lue SANS filtre : elle fournit la liste des unités et des assemblées
  // (filtres des autres onglets) ; le filtre d'unité y est appliqué à l'affichage.
  // D-HL-37 : gardée (`lead.city.{id}` · ov), relue au retour sur l'écran avec du réseau.
  const fetchOverview = useCallback(
    ({ timeout }: { timeout: number }) => getStudyLocalityOverview(localityId, undefined, { timeout }),
    [localityId],
  );
  const res = useLeadResource<StudyLocalityOverview>(leadCityResource(localityId, 'ov', {}), fetchOverview, {
    maxAgeMs: LEAD_AGE_MID,
    lru: 'stats',
    lock: { kind: 'city', localityId, tab: 'study' },
  });
  useReloadOn(reloadKey, res.refresh, online);
  const overviewDenied = res.refused && !!studyCityAccessDenied(res.error);
  useEffect(() => {
    if (overviewDenied) deny();
  }, [overviewDenied, deny]);
  const overview = res.data;
  const error = res.error && !res.data && online && !overviewDenied ? cityErrorMessage(res.error, t) : null;
  const offlineLine = useLeadOfflineLine(res);
  const loadOverview = res.refresh;

  const modules = overview?.modules ?? [];

  return (
    <>
      {modules.length > 1 && (
        <View style={styles.chips}>
          <Chip label={t('study.city.allModules')} selected={!moduleId} onPress={() => onModule(null)} />
          {modules.map((m) => (
            <Chip
              key={m.moduleId}
              label={m.code ?? m.name}
              selected={moduleId === m.moduleId}
              onPress={() => onModule(m.moduleId)}
            />
          ))}
        </View>
      )}

      {!!error && <ErrorBanner message={error} onRetry={loadOverview} />}
      {tab === 'overview' && !!offlineLine && <Text style={styles.muted}>{offlineLine}</Text>}

      {tab === 'overview' ? (
        overview ? (
          <OverviewTab overview={overview} moduleId={moduleId} />
        ) : (
          !error &&
          online && (
            <View style={styles.loadingBox}>
              <ActivityIndicator color={colors.moss} />
            </View>
          )
        )
      ) : tab === 'members' ? (
        <MembersTab
          localityId={localityId}
          reloadKey={reloadKey}
          moduleId={moduleId}
          overview={overview}
          onDenied={deny}
        />
      ) : (
        <StatsTab localityId={localityId} reloadKey={reloadKey} moduleId={moduleId} onDenied={deny} />
      )}
    </>
  );
}

/**
 * JOURNAL DE LA VILLE — offre Néhémie, code `JOURNAL` (D-OFF-05, JP 27/10 ; écran mobile D-OFF-03,
 * M-01 levée, JP 28/10). Port en lecture de l'onglet web (`CityStudy.tsx` › `CityJournalTab`) :
 * période (mois, trimestre, semestre, année — mêmes périodes que la Hiérarchie), synthèse, alerte
 * « sans CR depuis 3 semaines » (affichage seul, D-ASM-09 gelé), une ligne par assemblée, journal PDF
 * consolidé « Ville de {ville} » (générateur de la Hiérarchie, `printAndSharePdf`).
 * AUCUN NOM de personne : le serveur ne renvoie que des nombres (`attendeeCount`) et des noms
 * d'assemblée. Sans `JOURNAL` (liste `entitled = false`, ou 403 `MODULE_ACCESS_DENIED` / JOURNAL sur
 * n'importe quelle route, PDF compris) : l'onglet ENTIER est remplacé par le verrou Néhémie — sans
 * appeler `/locality/{id}/stats` quand la liste le dit déjà, jamais un toast, aucun prix ni bouton.
 */
function JournalTab({
  city,
  reloadKey,
  period,
  onPeriod,
}: {
  city: CityEntry;
  reloadKey: number;
  period: JournalPeriod;
  onPeriod: (p: JournalPeriod) => void;
}) {
  const { t, language } = useLanguage();
  const { me } = useAuth();
  const { online } = useNetworkStatus();
  const locks = useLeadLocks();
  // Droit retiré pendant la génération du PDF (fin de période, grâce échue) : verrou à la place de l'onglet.
  const [pdfDenied, setPdfDenied] = useState(false);
  const [generating, setGenerating] = useState(false);
  const { from, to } = journalRange(period);
  // D-HL-37 : statistiques de la période gardées par ville et par période (`lead.city.{id}` · journal), sans
  // appeler `/locality/{id}/stats` quand la liste dit déjà la ville sans `JOURNAL`.
  const fetchRows = useCallback(
    ({ timeout }: { timeout: number }) => getLocalityMeetingStats(city.localityId, from, to, { timeout }),
    [city.localityId, from, to],
  );
  const res = useLeadResource<UnitMeetingStats[]>(
    city.journalEntitled === false ? null : leadCityResource(city.localityId, 'journal', { from, to }),
    fetchRows,
    { maxAgeMs: LEAD_AGE_MID, lru: 'stats', lock: { kind: 'city', localityId: city.localityId, tab: 'journal' } },
  );
  useReloadOn(reloadKey, res.refresh, online);
  const deniedNow = res.refused && cityJournalAccessDenied(res.error);
  // D-HL-38 (JP 08/12) : hors ligne, un verrou JOURNAL mémorisé l'emporte sur tout contenu.
  const locked =
    pdfDenied ||
    deniedNow ||
    city.journalEntitled === false ||
    (!online && cityLocked(locks, city.localityId, 'journal'));
  const error = res.error && !res.data && online && !deniedNow ? cityErrorMessage(res.error, t) : null;
  const offlineLine = useLeadOfflineLine(res);
  const load = res.refresh;

  if (locked) return <StudyCityLock localityId={city.localityId} />;

  const rows = res.data;
  // L'alerte « sans CR depuis 3 semaines » se calcule au jour de la donnée, pas au jour de la consultation.
  const todayIso = dayOf(res.savedAt);
  const agg = rows ? aggregate(rows.map((r) => r.unitId), new Map(rows.map((r) => [r.unitId, r])), todayIso) : null;
  const fmtAvg = (v: number | null) => (v == null ? '—' : v.toLocaleString(language));
  const scopeLabel = t('study.city.journal.scope', { city: city.localityName });

  const generate = async () => {
    if (!agg || agg.meetingCount === 0 || generating || !online) return;
    setGenerating(true);
    try {
      const meetings = await listLocalityMeetings(city.localityId, from, to);
      const html = buildConsolidatedJournalHtml(
        { scopeLabel, period, stats: agg.rows, meetings, generatedOn: toLocalDate(new Date()), locale: language },
        t,
      );
      const outcome = await printAndSharePdf({
        html,
        fileName: journalFileName(scopeLabel, period),
        dialogTitle: t('assemblyLife.hierarchy.docTitle'),
      });
      if (outcome === 'unavailable') notify(t('common.appName'), t('assemblyLife.journal.shareUnavailable'));
    } catch (e: any) {
      // Droit retiré entre-temps (fin de période, grâce échue) : verrou à la place de l'onglet.
      if (cityJournalAccessDenied(e)) {
        setPdfDenied(true);
        // D-HL-38 (JP 08/12, OFF-6 étape F) : un 403 JOURNAL reçu par l'export est mémorisé comme les autres
        // (`lead.locks`) et retire aussitôt les vues gardées de la ville — hors ligne, jamais un contenu verrouillé.
        if (me?.id) await markCityLocked(me.id, city.localityId, 'journal');
      } else notify(t('common.appName'), e?.response?.data?.message ?? t('assemblyLife.journal.failed'));
    } finally {
      setGenerating(false);
    }
  };

  return (
    <View style={styles.block}>
      <JournalPeriodPicker period={period} onPeriod={onPeriod} />

      {!!error && <ErrorBanner message={error} onRetry={load} />}
      {!!offlineLine && <Text style={styles.muted}>{offlineLine}</Text>}

      {!agg ? (
        !error &&
        online && (
          <View style={styles.loadingBox}>
            <ActivityIndicator color={colors.moss} />
          </View>
        )
      ) : agg.unitCount === 0 ? (
        <Card variant="paper2" style={styles.empty}>
          <Ionicons name="home-outline" size={26} color={colors.ink3} />
          <Text style={styles.emptyText}>{t('study.city.noAssembly')}</Text>
        </Card>
      ) : (
        <>
          <View style={styles.kpis}>
            <Kpi label={t('assemblyLife.hierarchy.statMeetings')} value={String(agg.meetingCount)} />
            <Kpi label={t('assemblyLife.hierarchy.statActive')} value={`${agg.activeCount} / ${agg.unitCount}`} />
            <Kpi label={t('assemblyLife.hierarchy.statAverage')} value={fmtAvg(agg.average)} />
            <Kpi label={t('assemblyLife.hierarchy.statDistinct')} value={String(agg.distinctAttendees)} />
            <Kpi label={t('assemblyLife.hierarchy.statBread')} value={String(agg.breadBreakingCount)} />
            <Kpi
              label={t('assemblyLife.hierarchy.statAlert')}
              value={String(agg.alertRows.length)}
              alert={agg.alertRows.length > 0}
            />
          </View>

          {agg.alertRows.length > 0 && (
            <View style={styles.alertBox}>
              <Text style={styles.alertTitle}>⚠ {t('assemblyLife.hierarchy.alertTitle')}</Text>
              <Text style={styles.alertNames}>{agg.alertRows.map((r) => r.unitName).join(' · ')}</Text>
            </View>
          )}

          <Label style={styles.blockLabel}>{t('assemblyLife.hierarchy.unitsTitle')}</Label>
          {agg.rows.map((r) => (
            <JournalUnitRow key={r.unitId} row={r} todayIso={todayIso} />
          ))}

          <Text style={styles.muted}>
            {t('assemblyLife.hierarchy.distinctNote')} {t('study.city.journal.noNames')}
          </Text>

          <Button
            label={t('study.city.journal.pdf')}
            variant="soft"
            height={44}
            onPress={() => void generate()}
            loading={generating}
            disabled={agg.meetingCount === 0 || !online}
            style={{ marginTop: 6 }}
            iconLeft={<Ionicons name="document-text-outline" size={16} color={colors.moss} />}
          />
          {!online && <Text style={styles.muted}>{t('offline.onlineOnly')}</Text>}
        </>
      )}
    </View>
  );
}

/** Une assemblée de la ville : réunions de la période, présence moyenne, fractions de pain, dernier CR. */
function JournalUnitRow({ row, todayIso }: { row: UnitMeetingStats; todayIso: string }) {
  const { t, language } = useLanguage();
  const alert = isAlert(row, todayIso);
  // Plancher à 0 : un CR daté d'un jour à venir ne doit pas afficher « il y a -N j ».
  const days = row.lastMeetingDate ? Math.max(0, daysBetween(row.lastMeetingDate, todayIso)) : null;
  const avg = averageAttendance(row.attendanceTotal, row.meetingCount);
  const figures = [t('hierarchy.life.meetingsInPeriod', { count: row.meetingCount })];
  if (avg != null) figures.push(t('assemblyLife.hierarchy.averageLine', { value: avg.toLocaleString(language) }));
  if (row.breadBreakingCount > 0) {
    figures.push(`${t('assemblyLife.hierarchy.colBread')} : ${row.breadBreakingCount}`);
  }
  let last: string;
  if (alert) {
    last = `⚠ ${t('assemblyLife.hierarchy.noRecentReport')}`;
    if (days != null) last += ` · ${t('assemblyLife.hierarchy.lastReportShort', { count: days })}`;
  } else {
    last = t('assemblyLife.hierarchy.lastReport', { count: days ?? 0 });
  }
  return (
    <View style={styles.row}>
      <View style={{ flex: 1 }}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {row.unitName}
        </Text>
        <Text style={styles.rowMeta}>{figures.join(' · ')}</Text>
        <Text style={[styles.rowMeta, alert && { color: colors.clay }]}>{last}</Text>
      </View>
    </View>
  );
}

/** Période du journal (mois, trimestre, semestre, année ; flèches, jamais une période à venir). */
function JournalPeriodPicker({ period, onPeriod }: { period: JournalPeriod; onPeriod: (p: JournalPeriod) => void }) {
  const { t } = useLanguage();
  const next = shiftJournalPeriod(period, 1);
  const canGoNext = !isFuturePeriod(next);
  const label = periodLabel(period, t);
  return (
    <Card style={styles.periodCard}>
      <View style={styles.segments}>
        {PERIODICITIES.map((k) => (
          <Pressable
            key={k}
            onPress={() => onPeriod(currentPeriod(k))}
            style={[styles.segment, period.kind === k && styles.segmentOn]}
          >
            <Text style={[styles.segmentText, period.kind === k && styles.segmentTextOn]} numberOfLines={1}>
              {t(`assemblyLife.journal.kind.${k}`)}
            </Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.periodRow}>
        <Pressable
          onPress={() => onPeriod(shiftJournalPeriod(period, -1))}
          hitSlop={8}
          style={styles.navBtn}
          accessibilityLabel={t('hierarchy.life.previousPeriod')}
        >
          <Ionicons name="chevron-back" size={16} color={colors.ink2} />
        </Pressable>
        <Text style={styles.periodText}>{label.charAt(0).toUpperCase() + label.slice(1)}</Text>
        <Pressable
          onPress={() => canGoNext && onPeriod(next)}
          disabled={!canGoNext}
          hitSlop={8}
          style={[styles.navBtn, !canGoNext && { opacity: 0.3 }]}
          accessibilityLabel={t('hierarchy.life.nextPeriod')}
        >
          <Ionicons name="chevron-forward" size={16} color={colors.ink2} />
        </Pressable>
      </View>
    </Card>
  );
}

function fmtInstantDay(iso: string | null, t: Translate): string {
  return iso ? fmtIsoDay(toLocalDate(new Date(iso)), t) : '';
}

/** §7.4 — une carte par unité d'étude : chaque assemblée, ses leçons faites (✓) et sa dernière séance. */
function OverviewTab({ overview, moduleId }: { overview: StudyLocalityOverview; moduleId: string | null }) {
  const { t } = useLanguage();
  const modules = overview.modules.filter((m) => !moduleId || m.moduleId === moduleId);
  if (overview.assemblies.length === 0 || modules.length === 0) {
    return (
      <Card variant="paper2" style={styles.empty}>
        <Ionicons name="school-outline" size={26} color={colors.ink3} />
        <Text style={styles.emptyText}>
          {overview.assemblies.length === 0 ? t('study.city.noAssembly') : t('study.progress.noModules')}
        </Text>
      </Card>
    );
  }
  return (
    <>
      {modules.map((m) => (
        <View key={m.moduleId} style={styles.block}>
          <Label style={styles.blockLabel}>{[m.code, m.name].filter(Boolean).join(' · ')}</Label>
          {overview.assemblies.map((a) => {
            const row = a.modules.find((x) => x.moduleId === m.moduleId);
            const done = row?.lessonsDone ?? 0;
            const numbers = row?.doneLessonNumbers ?? [];
            const last = row?.lastSessionAt ?? null;
            return (
              <Card key={a.unitId} style={styles.assemblyCard}>
                <View style={styles.cardHead}>
                  <Text style={styles.rowTitle} numberOfLines={1}>
                    {a.unitName}
                  </Text>
                  <Text style={styles.count}>
                    {t('study.home.lessonsDone', { done, total: m.totalLessons })}
                  </Text>
                </View>
                <LessonCells module={m} done={numbers} />
                <Text style={styles.rowMeta}>
                  {[
                    t('study.city.memberCount', { count: a.memberCount }),
                    last ? t('study.progress.lastSession', { date: fmtInstantDay(last, t) }) : t('study.city.noSession'),
                  ].join(' · ')}
                </Text>
              </Card>
            );
          })}
        </View>
      ))}
    </>
  );
}

/** Une case par leçon (numéro), pleine si l'assemblée l'a faite (D-ETU-42). */
function LessonCells({ module, done }: { module: StudyLocalityModule; done: number[] }) {
  const { t } = useLanguage();
  const lessons =
    module.lessons.length > 0
      ? module.lessons
      : Array.from({ length: module.totalLessons }, (_, i) => ({ number: i + 1, title: '' }));
  return (
    <View style={styles.cells}>
      {lessons.map((l) => {
        const on = done.includes(l.number);
        return (
          <View
            key={l.number}
            style={[styles.cell, on && styles.cellOn]}
            accessibilityLabel={`${t('study.lesson', { number: l.number })} · ${on ? t('study.city.lessonDone') : t('study.progress.notDone')}`}
          >
            <Text style={[styles.cellText, on && styles.cellTextOn]}>{l.number}</Text>
          </View>
        );
      })}
    </View>
  );
}

const STATUSES: (StudyMemberStatus | null)[] = [null, 'TAUGHT', 'NOT_TAUGHT', 'MISSED'];

/** §7.5 — membres de la ville, filtres statut et assemblée (le filtre d'unité vient du parent). */
function MembersTab({
  localityId,
  reloadKey,
  moduleId,
  overview,
  onDenied,
}: {
  localityId: string;
  reloadKey: number;
  moduleId: string | null;
  overview: StudyLocalityOverview | null;
  onDenied: () => void;
}) {
  const { t, language } = useLanguage();
  const { online } = useNetworkStatus();
  const [status, setStatus] = useState<StudyMemberStatus | null>(null);
  const [unitId, setUnitId] = useState<string | null>(null);
  // D-HL-37 : une liste gardée par combinaison de filtres déjà consultée (`lead.city.{id}` · members, index LRU).
  const fetchMembers = useCallback(
    ({ timeout }: { timeout: number }) =>
      listStudyLocalityMembers(
        localityId,
        { status: status ?? undefined, moduleId: moduleId ?? undefined, unitId: unitId ?? undefined },
        { timeout },
      ),
    [localityId, status, moduleId, unitId],
  );
  const res = useLeadResource<StudyLocalityMember[]>(
    leadCityResource(localityId, 'members', { status, moduleId, unitId }),
    fetchMembers,
    { maxAgeMs: LEAD_AGE_MID, lru: 'stats', lock: { kind: 'city', localityId, tab: 'study' } },
  );
  useReloadOn(reloadKey, res.refresh, online);
  const deniedNow = res.refused && !!studyCityAccessDenied(res.error);
  useEffect(() => {
    if (deniedNow) onDenied();
  }, [deniedNow, onDenied]);
  const rows = res.data;
  const error = res.error && !res.data && online && !deniedNow ? cityErrorMessage(res.error, t) : null;
  const offlineLine = useLeadOfflineLine(res);
  const load = res.refresh;

  const unitOptions = useMemo(
    () => [
      { id: '', name: t('study.city.filters.allAssemblies') },
      ...(overview?.assemblies ?? []).map((a) => ({ id: a.unitId, name: a.unitName })),
    ],
    [overview, t],
  );
  const unitPick = unitOptions.find((o) => o.id === (unitId ?? '')) ?? unitOptions[0];

  return (
    <View style={styles.block}>
      <View style={styles.chips}>
        {STATUSES.map((s) => (
          <Chip
            key={s ?? 'ALL'}
            label={s ? t(`study.city.status.${s}`) : t('common.all')}
            selected={status === s}
            onPress={() => setStatus(s)}
          />
        ))}
      </View>
      {unitOptions.length > 2 && (
        <SelectField
          label={t('study.city.filters.assembly')}
          options={unitOptions}
          pick={unitPick}
          onChange={(o) => setUnitId(o.id || null)}
        />
      )}

      {!!error && <ErrorBanner message={error} onRetry={load} />}
      {!!offlineLine && <Text style={styles.muted}>{offlineLine}</Text>}

      {rows === null ? (
        !error &&
        online && (
          <View style={styles.loadingBox}>
            <ActivityIndicator color={colors.moss} />
          </View>
        )
      ) : rows.length === 0 ? (
        <Card variant="paper2" style={styles.empty}>
          <Ionicons name="people-outline" size={26} color={colors.ink3} />
          <Text style={styles.emptyText}>{t('study.city.noMember')}</Text>
        </Card>
      ) : (
        <>
          <Text style={styles.muted}>{t('study.city.memberCount', { count: rows.length })}</Text>
          {rows.map((m) => (
            <View key={m.userId} style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {m.fullName}
                </Text>
                <Text style={styles.rowMeta} numberOfLines={1}>
                  {[m.unitName, t('study.home.lessonsDone', { done: m.lessonsDone, total: m.totalLessons })].join(' · ')}
                </Text>
                <View style={styles.pillRow}>
                  <Text style={[styles.pill, m.taught ? styles.pillOn : styles.pillOff]}>
                    {t(`study.city.status.${m.taught ? 'TAUGHT' : 'NOT_TAUGHT'}`)}
                  </Text>
                </View>
                {m.missedLessons.length > 0 && (
                  <Text style={styles.missed}>
                    {t('study.city.missed', {
                      lessons: fmtMissed(m.missedLessons, moduleId, overview),
                    })}
                  </Text>
                )}
                {!!m.lastDoneAt && (
                  <Text style={styles.rowMeta}>{t('study.city.lastDone', { date: fmtInstantDay(m.lastDoneAt, t) })}</Text>
                )}
              </View>
              <Text style={styles.score}>
                {m.score != null && m.maxScore != null
                  ? t('study.score', { score: fmtPoints(m.score, language), max: fmtPoints(m.maxScore, language) })
                  : '–'}
              </Text>
            </View>
          ))}
        </>
      )}
    </View>
  );
}

/**
 * Leçons manquées d'un membre (§7.5 StudyMissedLesson). Sans filtre d'unité et quand le catalogue en
 * compte plusieurs, chaque numéro est préfixé du code de son unité (« UEMB1 · 3, UEMB2 · 3 »), sinon
 * « 3, 3 » serait ambigu (revue 27/10).
 */
function fmtMissed(
  lessons: StudyMissedLesson[],
  moduleId: string | null,
  overview: StudyLocalityOverview | null,
): string {
  const modules = overview?.modules ?? [];
  const prefixed = !moduleId && (modules.length > 1 || new Set(lessons.map((l) => l.moduleId)).size > 1);
  return lessons
    .map((l) => {
      if (!prefixed) return String(l.number);
      const m = modules.find((x) => x.moduleId === l.moduleId);
      const code = m?.code ?? m?.name;
      return code ? `${code} · ${l.number}` : String(l.number);
    })
    .join(', ');
}

/** Bornes locales d'une période (`YYYY-MM-DD`) ; le serveur les lit en Europe/Paris (§7.6). */
function periodRange(p: Period): { from: string; to: string } {
  const now = new Date();
  const y = now.getFullYear();
  if (p === 'lastYear') return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
  if (p === 'last12') {
    const start = new Date(y, now.getMonth() - 11, 1);
    return { from: toLocalDate(start), to: toLocalDate(now) };
  }
  return { from: `${y}-01-01`, to: toLocalDate(now) };
}

function fmtPercent(n: number | null, language: string): string {
  if (n == null) return '–';
  return `${fmtPoints(n, language)} %`;
}

/** « 2026-03 » → « mars 2026 ». */
function monthName(month: string, t: Translate): string {
  const [y, m] = month.split('-').map(Number);
  const names = t('common.monthsLong').split(',');
  return y && m && names[m - 1] ? `${names[m - 1]} ${y}` : month;
}

/** §7.6 — chiffres de la période et évolution mensuelle. */
function StatsTab({
  localityId,
  reloadKey,
  moduleId,
  onDenied,
}: {
  localityId: string;
  reloadKey: number;
  moduleId: string | null;
  onDenied: () => void;
}) {
  const { t, language } = useLanguage();
  const { online } = useNetworkStatus();
  const [period, setPeriod] = useState<Period>('year');
  // D-HL-37 : gardée par NOM de période (et non par bornes, qui glissent chaque jour) ; les bornes réellement servies
  // s'affichent (`stats.from` / `stats.to`), avec « Données du … » hors ligne.
  const fetchStats = useCallback(
    ({ timeout }: { timeout: number }) =>
      getStudyLocalityStats(localityId, { ...periodRange(period), moduleId: moduleId ?? undefined }, { timeout }),
    [localityId, period, moduleId],
  );
  const res = useLeadResource<StudyLocalityStats>(
    leadCityResource(localityId, 'stats', { period, moduleId }),
    fetchStats,
    { maxAgeMs: LEAD_AGE_MID, lru: 'stats', lock: { kind: 'city', localityId, tab: 'study' } },
  );
  useReloadOn(reloadKey, res.refresh, online);
  const deniedNow = res.refused && !!studyCityAccessDenied(res.error);
  useEffect(() => {
    if (deniedNow) onDenied();
  }, [deniedNow, onDenied]);
  const stats = res.data;
  const loading = res.loading && online;
  const error = res.error && !res.data && online && !deniedNow ? cityErrorMessage(res.error, t) : null;
  const offlineLine = useLeadOfflineLine(res);
  const load = res.refresh;

  const periods: { key: Period; label: string }[] = [
    { key: 'year', label: t('study.city.stats.periodYear') },
    { key: 'last12', label: t('study.city.stats.periodLast12') },
    { key: 'lastYear', label: t('study.city.stats.periodLastYear') },
  ];
  const maxSessions = Math.max(1, ...(stats?.months ?? []).map((m) => m.sessionCount));

  return (
    <View style={styles.block}>
      <View style={styles.chips}>
        {periods.map((p) => (
          <Chip key={p.key} label={p.label} selected={period === p.key} onPress={() => setPeriod(p.key)} />
        ))}
      </View>

      {!!error && <ErrorBanner message={error} onRetry={load} />}
      {!!offlineLine && <Text style={styles.muted}>{offlineLine}</Text>}

      {loading && !stats ? (
        <View style={styles.loadingBox}>
          <ActivityIndicator color={colors.moss} />
        </View>
      ) : (
        stats && (
          <>
            <Text style={styles.muted}>
              {t('study.city.stats.range', { from: fmtIsoDay(stats.from, t), to: fmtIsoDay(stats.to, t) })}
            </Text>
            <View style={styles.kpis}>
              <Kpi
                label={t('study.city.stats.assemblies')}
                value={t('study.city.stats.ofTotal', { value: stats.activeAssemblyCount, total: stats.assemblyCount })}
              />
              <Kpi
                label={t('study.city.stats.taughtMembers')}
                value={t('study.city.stats.ofTotal', { value: stats.taughtMemberCount, total: stats.memberCount })}
              />
              <Kpi label={t('study.city.stats.sessions')} value={String(stats.sessionCount)} />
              <Kpi label={t('study.city.stats.lessonsDone')} value={String(stats.lessonsDoneCount)} />
              <Kpi label={t('study.city.stats.copies')} value={String(stats.copyCount)} />
              <Kpi label={t('study.city.stats.average')} value={fmtPercent(stats.averagePercent, language)} />
            </View>

            <Label style={styles.blockLabel}>{t('study.city.stats.byMonth')}</Label>
            {stats.months.length === 0 ? (
              <Text style={styles.muted}>{t('study.city.stats.noData')}</Text>
            ) : (
              stats.months.map((m) => (
                <View key={m.month} style={styles.monthRow}>
                  <View style={styles.monthHead}>
                    <Text style={styles.monthName}>{monthName(m.month, t)}</Text>
                    <Text style={styles.rowMeta}>{fmtPercent(m.averagePercent, language)}</Text>
                  </View>
                  <View style={styles.bar}>
                    <View style={[styles.barFill, { width: `${Math.round((m.sessionCount / maxSessions) * 100)}%` }]} />
                  </View>
                  <Text style={styles.rowMeta}>
                    {[
                      t('study.city.stats.sessionsCount', { count: m.sessionCount }),
                      t('study.city.stats.copiesCount', { count: m.copyCount }),
                      t('study.city.stats.taughtCount', { count: m.taughtMemberCount }),
                    ].join(' · ')}
                  </Text>
                </View>
              ))
            )}
          </>
        )
      )}
    </View>
  );
}

function Kpi({ label, value, alert }: { label: string; value: string; alert?: boolean }) {
  return (
    <View style={styles.kpi}>
      <Text style={[styles.kpiValue, alert && { color: colors.clay }]}>{value}</Text>
      <Text style={styles.kpiLabel}>{label}</Text>
    </View>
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
  title: { fontFamily: fonts.serif, fontSize: 28, color: colors.ink, letterSpacing: -0.4, marginTop: 4 },
  loadingBox: { marginTop: 40, alignItems: 'center' },
  empty: { marginTop: 20, paddingHorizontal: 20, paddingVertical: 22, alignItems: 'center', gap: 8 },
  emptyText: { fontFamily: fonts.sans, fontSize: 13.5, color: colors.ink2, lineHeight: 20, textAlign: 'center' },
  muted: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 },
  membersLink: { marginTop: 14, paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 10 },
  membersLinkText: { flex: 1, fontFamily: fonts.sans, fontSize: 14, fontWeight: '600', color: colors.ink },
  // Jusqu'à six onglets (Bertoua ×3, Journal, Évènements, Enseignement) : rangée défilante, pas de colonnes égales.
  tabsScroll: { marginTop: 16, flexGrow: 0 },
  tabs: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: radii.md,
    backgroundColor: colors.mossTint,
    gap: 4,
  },
  tab: { paddingVertical: 9, paddingHorizontal: 14, borderRadius: radii.sm, alignItems: 'center' },
  tabOn: { backgroundColor: colors.moss },
  tabText: { fontFamily: fonts.sans, fontSize: 13.5, fontWeight: '500', color: colors.ink2 },
  tabTextOn: { color: colors.white },
  block: { marginTop: 16, gap: 8 },
  blockLabel: { marginTop: 8 },
  assemblyCard: { paddingHorizontal: 14, paddingVertical: 12, gap: 8 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  count: { fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.moss },
  cells: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  cell: {
    minWidth: 26,
    height: 26,
    paddingHorizontal: 4,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.paper2,
    borderWidth: 1,
    borderColor: colors.hair,
  },
  cellOn: { backgroundColor: colors.moss, borderColor: colors.mossDeep },
  cellText: { fontFamily: fonts.mono, fontSize: 11.5, color: colors.ink3 },
  cellTextOn: { color: colors.white },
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
  rowTitle: { flex: 1, fontFamily: fonts.serif, fontSize: 16, color: colors.ink },
  rowMeta: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, marginTop: 2 },
  pillRow: { flexDirection: 'row', marginTop: 6 },
  pill: {
    fontFamily: fonts.sans,
    fontSize: 11.5,
    fontWeight: '600',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    overflow: 'hidden',
  },
  pillOn: { color: colors.moss, backgroundColor: colors.mossTint2 },
  pillOff: { color: colors.ink2, backgroundColor: colors.hair },
  missed: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.clay, marginTop: 4 },
  score: { fontFamily: fonts.mono, fontSize: 13.5, color: colors.moss },
  kpis: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  kpi: {
    flexBasis: '47%',
    flexGrow: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: radii.md,
    backgroundColor: colors.paper,
    borderWidth: 1,
    borderColor: colors.hair,
  },
  kpiValue: { fontFamily: fonts.serif, fontSize: 22, color: colors.ink, letterSpacing: -0.3 },
  kpiLabel: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, marginTop: 2 },
  monthRow: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: radii.md,
    backgroundColor: colors.paper,
    borderWidth: 1,
    borderColor: colors.hair,
    gap: 6,
  },
  periodCard: { paddingHorizontal: 12, paddingVertical: 10 },
  segments: { flexDirection: 'row', gap: 4, padding: 3, borderRadius: 10, backgroundColor: colors.mossTint },
  segment: { flex: 1, alignItems: 'center', paddingVertical: 6, borderRadius: 8 },
  segmentOn: { backgroundColor: colors.moss },
  segmentText: { fontFamily: fonts.sans, fontSize: 12, fontWeight: '600', color: colors.ink2 },
  segmentTextOn: { color: colors.white },
  periodRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, marginTop: 8 },
  navBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.mossTint,
  },
  periodText: { fontFamily: fonts.serif, fontSize: 16, color: colors.ink, minWidth: 140, textAlign: 'center' },
  alertBox: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.clay,
    backgroundColor: colors.paper2,
  },
  alertTitle: { fontFamily: fonts.sans, fontSize: 12.5, fontWeight: '700', color: colors.clay },
  alertNames: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink2, marginTop: 2, lineHeight: 17 },
  monthHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  monthName: { fontFamily: fonts.sans, fontSize: 14, fontWeight: '600', color: colors.ink },
  bar: { height: 6, borderRadius: 3, backgroundColor: colors.mossTint2, overflow: 'hidden' },
  barFill: { height: 6, borderRadius: 3, backgroundColor: colors.moss },
});
