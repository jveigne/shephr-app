import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator, Switch } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Chip from '@/components/Chip';
import Label from '@/components/Label';
import Button from '@/components/Button';
import ErrorBanner from '@/components/ErrorBanner';
import CalebAssemblyLock from '@/components/CalebAssemblyLock';
import { colors, fonts } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import { getMeeting, listMeetings, type MeetingDetail, type MeetingSummary } from '@/services/assemblyApi';
import { useOfflineResource } from '@/services/offline/useOfflineResource';
import { getNetworkSnapshot } from '@/services/offline/network';
import { readOwned, writeOwned } from '@/services/offline/ownedStore';
import { FRESH, resMeeting, resMeetings, touchMeetingDetail } from '@/services/offline/assemblyCache';
import { hierarchyAccessDenied } from '@/services/entitlementsApi';
import { useEntitlementsChanged } from '@/hooks/useEntitlementsChanged';
import { toLocalDate } from '@/utils/format';
import { notify } from '@/utils/dialogs';
import { printAndSharePdf } from '@/utils/pdfShare';
import {
  PERIODICITIES,
  buildJournalHtml,
  currentPeriod,
  isFuturePeriod,
  journalFileName,
  periodLabel,
  periodRange,
  shiftPeriod,
  type Period,
  type Periodicity,
} from '@/utils/assemblyJournal';

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Détails chargés par paquets : un journal annuel compte ~50 réunions, inutile de tout lancer d'un coup. */
const DETAIL_BATCH = 4;

/** Erreur « détails manquants hors ligne » : le journal n'est jamais composé avec des réunions en moins. */
const OFFLINE_MISSING = 'ASSEMBLY_JOURNAL_OFFLINE_MISSING';

/**
 * D-HL-16 (JP 07/12, lot OFF-3) : détails lus d'abord en cache (`assembly.meeting.{id}`), puis au serveur pour ceux qui
 * manquent (écrits en cache, index LRU). Hors ligne avec un détail manquant : rien n'est composé (OFFLINE_MISSING).
 */
async function loadDetails(ids: string[], ownerId: string): Promise<MeetingDetail[]> {
  const cached = await Promise.all(ids.map((id) => readOwned<MeetingDetail>(ownerId, resMeeting(id))));
  const missing = ids.filter((_, i) => !cached[i]?.value);
  if (missing.length > 0 && !getNetworkSnapshot().online) throw new Error(OFFLINE_MISSING);
  const fetched = new Map<string, MeetingDetail>();
  for (let i = 0; i < missing.length; i += DETAIL_BATCH) {
    const chunk = await Promise.all(missing.slice(i, i + DETAIL_BATCH).map((id) => getMeeting(id)));
    for (const d of chunk) {
      fetched.set(d.id, d);
      await writeOwned(ownerId, resMeeting(d.id), d);
      void touchMeetingDetail(ownerId, d.id);
    }
  }
  return ids.map((id, i) => cached[i]?.value ?? fetched.get(id)!).filter(Boolean);
}

/**
 * Journal PDF de l'assemblée (JP 08/10) — voir `utils/assemblyJournal.ts`.
 *
 * On choisit une périodicité (mois, trimestre, semestre, année) et la période, puis le PDF est
 * composé sur l'appareil (expo-print) et remis à la feuille de partage : enregistrer dans
 * Fichiers, envoyer par WhatsApp ou e-mail. Sur le web, `printAsync` ouvre la boîte d'impression
 * du navigateur (« Enregistrer en PDF »).
 * Lecture seule : mêmes données et mêmes gardes que la liste des réunions (RG-ASM-05).
 * D-OFF-02 (JP 27/10) : gratuit pour l'assemblée gratuite du compte ; sur une autre assemblée, un
 * 403 `MODULE_ACCESS_DENIED` / `HIERARCHIE_SUIVI` affiche le verrou Caleb à la place de l'écran.
 * D-HL-16 / RG-HL-40 (JP 07/12, lot OFF-3, contrat 07_12_2026/04 §6.5) : lecture EN CACHE — réunions de l'année
 * (`assembly.meetings.{unitId}.{year}`) et détails (`assembly.meeting.{id}`) ; seuls les détails jamais lus sont
 * demandés au serveur (hors ligne : « Disponible avec du réseau »). Le journal ne reprend que les CR acceptés par le
 * serveur (document officiel) : un CR encore sur le téléphone n'y est pas.
 */
export default function AssemblyJournalScreen() {
  const { t, language } = useLanguage();
  const { me } = useAuth();
  const { unitId, unitName, cityName } = useLocalSearchParams<{
    unitId: string;
    unitName?: string;
    cityName?: string;
  }>();

  const [period, setPeriod] = useState<Period>(() => currentPeriod('month'));
  const [includeAttendees, setIncludeAttendees] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [lockedByAction, setLockedByAction] = useState(false);

  // Une période tient toujours dans une année : la liste de l'année suffit, filtrée ici.
  const yearRes = useOfflineResource<MeetingSummary[]>(
    unitId ? resMeetings(unitId, period.year) : 'assembly.none',
    ({ timeout }) => listMeetings(unitId!, period.year, { timeout }),
    { enabled: !!unitId, maxAgeMs: FRESH.meetings, revalidateOnFocus: false },
  );
  const yearMeetings = yearRes.data;
  const locked = lockedByAction || yearRes.refused || !!hierarchyAccessDenied(yearRes.error);
  const error =
    yearMeetings === null && !yearRes.loading && !locked
      ? getNetworkSnapshot().online
        ? t('assemblyLife.loadFailed')
        : t('offline.banner.noData')
      : null;

  // D-ESS-01 (JP 30/11) : année offerte Caleb activée depuis le verrou → relecture (un nouveau 403
  // remet le verrou).
  useEntitlementsChanged(() => {
    setLockedByAction(false);
    void yearRes.refresh();
  });

  const retry = () => {
    void yearRes.refresh();
  };

  const inPeriod = useMemo(() => {
    if (!yearMeetings) return [];
    const { from, to } = periodRange(period);
    return yearMeetings.filter((m) => m.meetingDate >= from && m.meetingDate <= to);
  }, [yearMeetings, period]);

  const next = shiftPeriod(period, 1);
  const canGoNext = !isFuturePeriod(next);

  const changeKind = (kind: Periodicity) => setPeriod(currentPeriod(kind));

  const onGenerate = async () => {
    if (!unitId || !me?.id || inPeriod.length === 0) return;
    setGenerating(true);
    try {
      const details = await loadDetails(
        inPeriod.map((m) => m.id),
        me.id,
      );
      const html = buildJournalHtml(
        {
          unitName: unitName || details[0]?.unitName || '',
          cityName: cityName || null,
          period,
          meetings: details,
          includeAttendees,
          generatedOn: toLocalDate(new Date()),
          locale: language,
        },
        t,
      );

      // Impression / renommage / partage : `utils/pdfShare.ts` (correctif SDK 57 `File.move` inclus).
      const outcome = await printAndSharePdf({
        html,
        fileName: journalFileName(unitName || 'assemblee', period),
        dialogTitle: t('assemblyLife.journal.title'),
      });
      if (outcome === 'unavailable') {
        notify(t('common.appName'), t('assemblyLife.journal.shareUnavailable'));
      }
    } catch (e: any) {
      if (hierarchyAccessDenied(e)) {
        setLockedByAction(true);
        return;
      }
      if (e?.message === OFFLINE_MISSING) {
        notify(t('common.appName'), t('offline.onlineOnlyHint'));
        return;
      }
      notify(t('common.appName'), e?.response?.data?.message ?? t('assemblyLife.journal.failed'));
    } finally {
      setGenerating(false);
    }
  };

  if (locked) {
    return (
      <ScreenShell>
        <View style={styles.headerRow}>
          <Pressable onPress={() => router.back()} hitSlop={10}>
            <Ionicons name="chevron-back" size={22} color={colors.ink2} />
          </Pressable>
        </View>
        <Text style={styles.title}>{t('assemblyLife.journal.title')}</Text>
        {!!unitName && (
          <Text style={styles.subtitle}>
            {unitName}
            {cityName ? ` · ${cityName}` : ''}
          </Text>
        )}
        <CalebAssemblyLock />
      </ScreenShell>
    );
  }

  return (
    <ScreenShell>
      <View style={styles.headerRow}>
        <Pressable onPress={() => router.back()} hitSlop={10}>
          <Ionicons name="chevron-back" size={22} color={colors.ink2} />
        </Pressable>
      </View>
      <Text style={styles.title}>{t('assemblyLife.journal.title')}</Text>
      {!!unitName && (
        <Text style={styles.subtitle}>
          {unitName}
          {cityName ? ` · ${cityName}` : ''}
        </Text>
      )}

      {!!error && <ErrorBanner message={error} onRetry={retry} />}

      <Card style={styles.card}>
        <Label style={{ marginBottom: 10 }}>{t('assemblyLife.journal.periodicity')}</Label>
        <View style={styles.chipWrap}>
          {PERIODICITIES.map((k) => (
            <Chip
              key={k}
              label={t(`assemblyLife.journal.kind.${k}`)}
              selected={period.kind === k}
              onPress={() => changeKind(k)}
            />
          ))}
        </View>

        <View style={styles.periodRow}>
          <Pressable onPress={() => setPeriod(shiftPeriod(period, -1))} hitSlop={8} style={styles.navBtn}>
            <Ionicons name="chevron-back" size={18} color={colors.ink2} />
          </Pressable>
          <Text style={styles.periodText}>{capitalize(periodLabel(period, t))}</Text>
          <Pressable
            onPress={() => canGoNext && setPeriod(next)}
            disabled={!canGoNext}
            hitSlop={8}
            style={[styles.navBtn, !canGoNext && { opacity: 0.3 }]}
          >
            <Ionicons name="chevron-forward" size={18} color={colors.ink2} />
          </Pressable>
        </View>

        <View style={styles.countRow}>
          {yearMeetings === null && yearRes.loading ? (
            <ActivityIndicator color={colors.moss} />
          ) : (
            <Text style={styles.countText}>
              {t('assemblyLife.journal.reportCount', { count: inPeriod.length })}
            </Text>
          )}
        </View>
      </Card>

      <Card style={styles.card}>
        <Pressable style={styles.switchRow} onPress={() => setIncludeAttendees((v) => !v)}>
          <Text style={styles.switchLabel}>{t('assemblyLife.reportUi.includeAttendees')}</Text>
          <Switch
            value={includeAttendees}
            onValueChange={setIncludeAttendees}
            trackColor={{ true: colors.moss, false: colors.hairStrong }}
            thumbColor={colors.paper2}
          />
        </Pressable>
        <Text style={styles.hint}>{t('assemblyLife.journal.contentHint')}</Text>
      </Card>

      <Button
        label={t('assemblyLife.journal.generate')}
        onPress={onGenerate}
        loading={generating}
        disabled={inPeriod.length === 0}
        style={{ marginTop: 18 }}
        iconLeft={<Ionicons name="document-text-outline" size={18} color={colors.white} />}
      />
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center' },
  title: { fontFamily: fonts.serif, fontSize: 26, color: colors.ink, letterSpacing: -0.4, marginTop: 8 },
  subtitle: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3, marginTop: 4 },
  card: { marginTop: 14, paddingHorizontal: 16, paddingVertical: 16 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  periodRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
    marginTop: 18,
  },
  navBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.mossTint,
  },
  periodText: {
    fontFamily: fonts.serif,
    fontSize: 20,
    color: colors.ink,
    minWidth: 170,
    textAlign: 'center',
  },
  countRow: { marginTop: 14, alignItems: 'center', minHeight: 20 },
  countText: { fontFamily: fonts.sans, fontSize: 13.5, color: colors.ink2 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  switchLabel: { flex: 1, fontFamily: fonts.sans, fontSize: 14.5, fontWeight: '600', color: colors.ink },
  hint: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, lineHeight: 18, marginTop: 10 },
});
