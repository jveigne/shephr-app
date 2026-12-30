import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator } from 'react-native';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Label from '@/components/Label';
import Button from '@/components/Button';
import ErrorBanner from '@/components/ErrorBanner';
import MeetingReportCard from '@/components/MeetingReportCard';
import CalebAssemblyLock from '@/components/CalebAssemblyLock';
import { GuestKindBadge } from '@/components/AssemblyGuestEditor';
import { colors, fonts } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import {
  getMeeting,
  listTeachingModules,
  type AssemblyGuestKind,
  type MeetingDetail,
  type TeachingModule,
} from '@/services/assemblyApi';
import { hierarchyAccessDenied, ENTITLEMENT_HIERARCHIE_SUIVI } from '@/services/entitlementsApi';
import { useEntitlementsChanged } from '@/hooks/useEntitlementsChanged';
import { useOfflineResource } from '@/services/offline/useOfflineResource';
import { useNetworkStatus } from '@/services/offline/network';
import { offlineDateParams } from '@/services/offline/syncStatus';
import { isLocalRef, refClientId } from '@/services/offline/lotKit';
import {
  deleteLocalMeeting,
  discardLocal,
  keepMine,
  resendLocal,
  serverIdOfLocal,
  useAssemblyLocal,
  type LocalMeeting,
} from '@/services/offline/assemblyLocal';
import { EMPTY_LOCAL, localDetail, localStatus } from '@/services/offline/assemblyView';
import {
  FRESH,
  RES_MODULES,
  meetingStamp,
  resMeeting,
  touchMeetingDetail,
  writeMeetingEcho,
} from '@/services/offline/assemblyCache';
import { closedOn } from '@/utils/closedOnDate';
import { offlineFailureReason } from '@/utils/offlineErrors';
import { fmtIsoDay, formatChapters, type MeetingReportInput } from '@/utils/meetingReport';
import { confirmDialog, notify } from '@/utils/dialogs';

const NONE = 'assembly.none';

/**
 * Détail d'un compte rendu — §6.3 plan 23/09 (lot L5).
 * Lecture : public RG-ASM-05 (CR complet, présents inclus — [HYPOTHÈSE] du plan).
 * Modifier / supprimer (soft delete) : seulement si `canWrite` (RG-ASM-04, D-ASM-03).
 * D-OFF-02 (JP 27/10) : le CR d'une autre assemblée que l'assemblée gratuite relève de l'offre Caleb
 * — 403 `MODULE_ACCESS_DENIED` / `HIERARCHIE_SUIVI` → verrou Caleb à la place du CR.
 * Lot JRN (JP 30/11, contrat `30_11_2026/03` §8.2) : présents = comptes + personnes sans
 * l'application mêlés par nom (pastille Frère / Invité, D-JRN-01) ; carte « Ce que nous avons fait
 * en plus » (D-JRN-08) ; carte « Sujets de prière » (cadenas) seulement si le SERVEUR dit
 * `prayerTopicsVisible` (D-JRN-09 / RG-JRN-13) — jamais dans le texte copiable (D-JRN-10).
 *
 * D-HL-16 / D-HL-21 (JP 07/12, lot OFF-3, contrat 07_12_2026/04 §6.5) : LOCAL D'ABORD — détail en cache
 * (`assembly.meeting.{id}`) ou CR du téléphone (`l-{clientId}`, redirigé vers l'id du serveur dès qu'il en a un) ; une
 * modification en attente s'affiche par-dessus le détail du serveur. Copier / partager marche hors ligne sur l'état
 * affiché (`utils/meetingReport` inchangé). Supprimer = suppression locale puis file (une création jamais tentée est
 * simplement retirée). Refus : « Non envoyé — raison », « Renvoyer » / « Abandonner ma version » ; conflit
 * `MEETING_CHANGED_SINCE` : « Reprendre la version du serveur » / « Garder ma version » (EN LIGNE).
 */
export default function MeetingDetailScreen() {
  const { t } = useLanguage();
  const { me } = useAuth();
  const ownerId = me?.id ?? null;
  const net = useNetworkStatus();
  const { id } = useLocalSearchParams<{ id: string }>();
  const localStore = useAssemblyLocal();
  const local = localStore.ownerId && localStore.ownerId === ownerId ? localStore.value : EMPTY_LOCAL;
  const [busy, setBusy] = useState(false);

  // `l-{clientId}` : CR du téléphone ; s'il a reçu son id du serveur, l'écran passe sur celui-ci.
  const localClientId = id && isLocalRef(id) ? refClientId(id) : null;
  const ownLocal: LocalMeeting | null = localClientId ? (local.meetings[localClientId] ?? null) : null;
  const redirectTo = localClientId ? serverIdOfLocal(localClientId) : null;
  useEffect(() => {
    if (redirectTo) router.replace(`/(tabs)/assembly/meeting/${redirectTo}` as Href);
  }, [redirectTo]);

  const serverId = id && !localClientId ? id : null;
  const lm: LocalMeeting | null =
    ownLocal ?? (serverId ? (Object.values(local.meetings).find((m) => m.serverId === serverId) ?? null) : null);
  const status = lm ? localStatus(lm) : null;

  const detailRes = useOfflineResource<MeetingDetail>(
    serverId ? resMeeting(serverId) : NONE,
    async ({ timeout }) => {
      const d = await getMeeting(serverId!, { timeout });
      if (ownerId) void touchMeetingDetail(ownerId, serverId!);
      return d;
    },
    { enabled: !!serverId, maxAgeMs: FRESH.meeting, revalidateOnFocus: false },
  );
  const modulesRes = useOfflineResource<TeachingModule[]>(
    RES_MODULES,
    ({ timeout }) => listTeachingModules({ timeout }),
    { enabled: !!lm, maxAgeMs: FRESH.modules, revalidateOnFocus: false },
  );

  // D-ESS-01 (JP 30/11) : année offerte Caleb activée depuis le verrou → relecture sans relancer l'app.
  useEntitlementsChanged(() => {
    void detailRes.refresh();
  });

  const base = detailRes.data;
  // Objet local en attente ou refusé : son état est affiché par-dessus le détail du serveur.
  const detail: MeetingDetail | null = useMemo(
    () => (lm && (status || !base) ? localDetail(lm, local, modulesRes.data, base) : base),
    [lm, status, base, local, modulesRes.data],
  );

  const lockedRead = detailRes.refused || !!hierarchyAccessDenied(detailRes.error);
  // A11 (JP 07/12) : CR refusé faute d'offre Caleb → verrou en plus du « Non envoyé ».
  const lockedWrite =
    status?.kind === 'rejected' &&
    status.failure.code === 'MODULE_ACCESS_DENIED' &&
    status.failure.details?.moduleCode === ENTITLEMENT_HIERARCHIE_SUIVI;
  // CR local retiré (abandonné, ou supprimé avant tout envoi) sans id du serveur : introuvable.
  const notFound =
    !detail &&
    ((!!localClientId && !ownLocal && !redirectTo) ||
      (detailRes.error as { response?: { status?: number } } | null)?.response?.status === 404);
  const missing = !detail && !detailRes.loading && !lockedRead;
  const when = offlineDateParams(detailRes.savedAt);

  const reportInput: MeetingReportInput | null = useMemo(
    () =>
      detail && {
        meetingDate: detail.meetingDate,
        unitName: detail.unitName ?? '',
        // D-JRN-05 (JP 30/11) : FRERE sans l'application avec les comptes, invités à part.
        attendeeNames: [
          ...detail.attendees.map((a) => a.displayName),
          ...detail.guests.filter((g) => g.kind === 'FRERE').map((g) => g.displayName),
        ],
        invitedNames: detail.guests.filter((g) => g.kind === 'INVITE').map((g) => g.displayName),
        breadBreaking: detail.breadBreaking,
        bookTitle: detail.bookTitle || detail.moduleName,
        chapters: [...detail.chapters].sort((a, b) => a.orderIndex - b.orderIndex),
        notes: detail.notes,
      },
    [detail],
  );

  // D-JRN-01 (JP 30/11) : comptes et personnes sans l'application, triés ensemble.
  const presentRows: { key: string; name: string; kind: AssemblyGuestKind | null }[] = useMemo(
    () =>
      detail
        ? [
            ...detail.attendees.map((a) => ({ key: `u-${a.userId}`, name: a.displayName, kind: null })),
            ...detail.guests.map((g) => ({ key: `g-${g.guestId}`, name: g.displayName, kind: g.kind })),
          ].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
        : [],
    [detail],
  );
  const invitedCount = detail?.guests.filter((g) => g.kind === 'INVITE').length ?? 0;

  const conflict = status?.kind === 'rejected' && status.failure.code === 'MEETING_CHANGED_SINCE';
  // JP 29/12 (contrat 29_12_2026/02 §10.2) : réunion datée après l'arrêt de l'assemblée.
  const closed = status?.kind === 'rejected' && !!closedOn(status.failure) && !lm?.deleted;

  const onDelete = async () => {
    if (!detail) return;
    const ok = await confirmDialog(
      t('common.appName'),
      t('assemblyLife.detail.deleteConfirm'),
      t('common.delete'),
      true,
    );
    if (!ok) return;
    // D-HL-16 (JP 07/12) : suppression enregistrée sur le téléphone, envoyée par la file (jamais d'attente réseau).
    const res = await deleteLocalMeeting({
      localClientId: lm?.clientId ?? null,
      serverId,
      base:
        serverId && base
          ? {
              unitId: base.unitId,
              unitName: base.unitName ?? '',
              state: {
                meetingDate: base.meetingDate,
                breadBreaking: base.breadBreaking,
                attendeeIds: base.attendees.map((a) => a.userId),
                moduleId: base.moduleId,
                chapterIds: base.chapters.map((c) => c.id),
                guestRefs: base.guests.map((g) => g.guestId),
                notes: base.notes ?? '',
                prayerTopics: null,
              },
              baseUpdatedAt: meetingStamp(base),
              prayerTopicsVisible: base.prayerTopicsVisible,
              guestLabels: Object.fromEntries(base.guests.map((g) => [g.guestId, { name: g.displayName, kind: g.kind }])),
              attendeeNames: Object.fromEntries(base.attendees.map((a) => [a.userId, a.displayName])),
            }
          : null,
    });
    if (!res) {
      notify(t('common.appName'), t('errors.deleteFailed'));
      return;
    }
    router.back();
  };

  const onEditDate = () => {
    if (!lm) return;
    router.push({ pathname: '/(tabs)/assembly/form', params: { id: `l-${lm.clientId}` } } as unknown as Href);
  };

  const onResend = async () => {
    if (!lm) return;
    await resendLocal('meeting', lm.clientId);
  };

  /** « Abandonner ma version » / « Reprendre la version du serveur » : l'objet local disparaît. */
  const onDiscard = async () => {
    if (!lm) return;
    // JP 29/12 : hors conflit, le téléphone porte la seule trace de ce compte rendu — on confirme.
    if (!conflict && !(await confirmDialog(t('offline.screen.rejectedTitle'), t('offline.screen.dismissConfirm'), t('common.delete'), true))) return;
    if (!(await discardLocal('meeting', lm.clientId))) {
      notify(t('common.appName'), t('offline.onlineOnlyHint'));
      return;
    }
    if (!lm.serverId) router.back();
  };

  /** « Garder ma version » (EN LIGNE) : la date du CR du serveur devient la base, l'objet repart. */
  const onKeepMine = async () => {
    if (!lm?.serverId || !ownerId) return;
    setBusy(true);
    try {
      const fresh = await getMeeting(lm.serverId);
      await writeMeetingEcho(ownerId, fresh);
      await keepMine(lm.clientId, meetingStamp(fresh));
    } catch (e: any) {
      notify(t('common.appName'), e?.response?.data?.message ?? t('offline.onlineOnlyHint'));
    } finally {
      setBusy(false);
    }
  };

  if (detailRes.loading && !detail) {
    return (
      <ScreenShell>
        <View style={{ marginTop: 60, alignItems: 'center' }}>
          <ActivityIndicator color={colors.moss} />
        </View>
      </ScreenShell>
    );
  }

  const canWrite = !!detail?.canWrite && !(lm?.deleted && status?.kind !== 'rejected');

  return (
    <ScreenShell>
      <View style={styles.headerRow}>
        <Pressable onPress={() => router.back()} hitSlop={10}>
          <Ionicons name="chevron-back" size={22} color={colors.ink2} />
        </Pressable>
        <View style={{ flex: 1 }} />
        {canWrite && detail && (
          <>
            <Pressable
              style={styles.iconBtn}
              hitSlop={8}
              onPress={() =>
                router.push({
                  pathname: '/(tabs)/assembly/form',
                  params: { id: detail.id },
                } as unknown as Href)
              }
            >
              <Ionicons name="create-outline" size={16} color={colors.moss} />
            </Pressable>
            <Pressable style={[styles.iconBtn, styles.delBtn]} hitSlop={8} onPress={onDelete}>
              <Ionicons name="trash-outline" size={16} color={colors.clay} />
            </Pressable>
          </>
        )}
      </View>

      {missing && (
        <ErrorBanner
          message={
            notFound
              ? t('assemblyLife.detail.notFound')
              : net.online
                ? t('assemblyLife.loadFailed')
                : t('offline.banner.noData')
          }
          onRetry={serverId ? () => void detailRes.refresh() : undefined}
        />
      )}
      {lockedRead && !detail && <CalebAssemblyLock />}
      {!net.online && !!when && !!detail && !status && (
        <Text style={styles.savedAt}>{t('offline.savedAt', { date: t('offline.dateAt', when) })}</Text>
      )}

      {/* D-HL-16 / D-HL-18 (JP 07/12) : état local du CR — en attente, refusé, ou en conflit. */}
      {status?.kind === 'pending' && (
        <Card variant="paper2" style={styles.localCard}>
          <Ionicons name="cloud-upload-outline" size={16} color={colors.earthDeep} />
          <Text style={[styles.localText, { flex: 1 }]}>{t('offline.assembly.localDraft')}</Text>
        </Card>
      )}
      {status?.kind === 'rejected' && lm && (
        <Card variant="paper2" style={styles.rejectCard}>
          <Text style={styles.rejectText}>
            {conflict
              ? t('offline.assembly.conflict')
              : t('offline.assembly.notSent', { reason: offlineFailureReason(status.failure, t, 'assembly.meeting') })}
          </Text>
          {lockedWrite && <CalebAssemblyLock compact />}
          <View style={styles.rejectActions}>
            {conflict ? (
              <>
                <Button
                  label={t('offline.assembly.keepMine')}
                  onPress={onKeepMine}
                  loading={busy}
                  disabled={!net.online || busy}
                  height={42}
                  style={{ flex: 1 }}
                />
                <Button
                  label={t('offline.assembly.useServer')}
                  variant="ghost"
                  onPress={onDiscard}
                  disabled={busy}
                  height={42}
                  style={{ flex: 1 }}
                />
              </>
            ) : (
              <>
                <Button
                  label={t(closed ? 'offline.closedOn.editDate' : 'offline.assembly.resend')}
                  onPress={closed ? onEditDate : onResend}
                  height={42}
                  style={{ flex: 1 }}
                />
                <Button
                  label={t(closed ? 'common.delete' : 'offline.assembly.remove')}
                  variant="ghost"
                  onPress={onDiscard}
                  height={42}
                  style={{ flex: 1 }}
                />
              </>
            )}
          </View>
          {conflict && !net.online && <Text style={styles.hint}>{t('offline.onlineOnly')}</Text>}
        </Card>
      )}

      {detail && reportInput && (
        <>
          <Label style={{ marginTop: 8 }}>{t('assemblyLife.detail.title')}</Label>
          <Text style={styles.title}>{fmtIsoDay(detail.meetingDate, t)}</Text>
          <Text style={styles.subtitle}>{detail.unitName}</Text>

          <Card style={styles.card}>
            <InfoRow
              icon="restaurant-outline"
              label={t('assemblyLife.breadBreaking')}
              value={detail.breadBreaking ? t('assemblyLife.detail.yes') : t('assemblyLife.detail.no')}
            />
            <InfoRow
              icon="book-outline"
              label={t('assemblyLife.detail.reading')}
              value={
                reportInput.bookTitle && reportInput.chapters.length > 0
                  ? `${reportInput.bookTitle} — ${formatChapters(reportInput.chapters, t)}`
                  : t('assemblyLife.noReading')
              }
            />
          </Card>

          <Card style={styles.card}>
            <Label style={{ marginBottom: 8 }}>
              {t('assemblyLife.detail.attendees')} · {presentRows.length}
              {invitedCount > 0 ? ` · ${t('assemblyLife.invitedSuffix', { count: invitedCount })}` : ''}
            </Label>
            {presentRows.length === 0 ? (
              <Text style={styles.hint}>{t('assemblyLife.detail.noAttendees')}</Text>
            ) : (
              presentRows.map((p) => (
                <View key={p.key} style={styles.personRow}>
                  <Ionicons name="person-outline" size={15} color={colors.mossSoft} />
                  <Text style={[styles.personName, { flex: 1 }]}>{p.name}</Text>
                  {p.kind && <GuestKindBadge kind={p.kind} />}
                </View>
              ))
            )}
          </Card>

          {!!detail.notes && (
            <Card style={styles.card}>
              <Label>{t('assemblyLife.detail.notes')}</Label>
              <Text style={styles.longText} selectable>
                {detail.notes}
              </Text>
            </Card>
          )}

          {detail.prayerTopicsVisible && !!detail.prayerTopics && (
            <Card style={styles.card}>
              <View style={styles.prayerHead}>
                <Ionicons name="lock-closed-outline" size={14} color={colors.ink3} />
                <Label style={{ flex: 1 }}>{t('assemblyLife.detail.prayerTopics')}</Label>
                <Text style={styles.confidential}>{t('assemblyLife.detail.confidential')}</Text>
              </View>
              <Text style={styles.longText} selectable>
                {detail.prayerTopics}
              </Text>
            </Card>
          )}

          <MeetingReportCard input={reportInput} />
        </>
      )}
    </ScreenShell>
  );
}

function InfoRow({ icon, label, value }: { icon: any; label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <Ionicons name={icon} size={17} color={colors.mossSoft} />
      <View style={{ flex: 1 }}>
        <Text style={styles.infoLabel}>{label}</Text>
        <Text style={styles.infoValue}>{value}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.mossTint2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  delBtn: { backgroundColor: colors.mossTint },
  title: { fontFamily: fonts.serif, fontSize: 26, color: colors.ink, letterSpacing: -0.4, marginTop: 4 },
  subtitle: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3, marginTop: 4 },
  card: { marginTop: 14, paddingHorizontal: 16, paddingVertical: 14, gap: 12 },
  infoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  infoLabel: {
    fontFamily: fonts.sans,
    fontSize: 11.5,
    color: colors.ink3,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  infoValue: { fontFamily: fonts.sans, fontSize: 14, color: colors.ink, marginTop: 2, lineHeight: 19 },
  hint: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3 },
  personRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  personName: { fontFamily: fonts.sans, fontSize: 14, color: colors.ink },
  longText: { fontFamily: fonts.sans, fontSize: 14, color: colors.ink, lineHeight: 20 },
  prayerHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  confidential: {
    fontFamily: fonts.sans,
    fontSize: 10.5,
    fontWeight: '700',
    color: colors.ink3,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  savedAt: { fontFamily: fonts.sans, fontSize: 11.5, color: colors.ink3, marginTop: 8 },
  localCard: { marginTop: 12, paddingHorizontal: 14, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 8 },
  localText: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.earthDeep, fontWeight: '600' },
  rejectCard: { marginTop: 12, paddingHorizontal: 14, paddingVertical: 12, gap: 10 },
  rejectText: { fontFamily: fonts.sans, fontSize: 13, color: colors.clay, fontWeight: '600', lineHeight: 18 },
  rejectActions: { flexDirection: 'row', gap: 10 },
});
