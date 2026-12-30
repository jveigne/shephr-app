import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator, RefreshControl } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Button from '@/components/Button';
import ErrorBanner from '@/components/ErrorBanner';
import CalebAssemblyLock from '@/components/CalebAssemblyLock';
import AssemblyGuestEditor, { GuestKindBadge } from '@/components/AssemblyGuestEditor';
import { colors, fonts } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import {
  assemblyErrorMessage,
  deleteAssemblyGuest,
  listAssemblyGuests,
  updateAssemblyGuest,
  type AssemblyGuest,
} from '@/services/assemblyApi';
import { hierarchyAccessDenied } from '@/services/entitlementsApi';
import { useEntitlementsChanged } from '@/hooks/useEntitlementsChanged';
import { useOfflineResource } from '@/services/offline/useOfflineResource';
import { useNetworkStatus } from '@/services/offline/network';
import { offlineDateParams } from '@/services/offline/syncStatus';
import { discardLocal, resendLocal, useAssemblyLocal, type LocalGuest } from '@/services/offline/assemblyLocal';
import { EMPTY_LOCAL, guestChoices, localStatus, unsentGuests } from '@/services/offline/assemblyView';
import { FRESH, resGuestsAll } from '@/services/offline/assemblyCache';
import { offlineFailureReason } from '@/utils/offlineErrors';
import { fmtIsoDay } from '@/utils/meetingReport';
import { confirmDialog, notify } from '@/utils/dialogs';

/**
 * Personnes sans l'application d'une assemblée — lot JRN (JP 30/11, contrat
 * `30_11_2026/03_Contrat_Journal_Sans_App_Notes_Priere.md` §8.2), `?unitId=&unitName=`.
 *
 * - D-JRN-01 / D-JRN-04 : liste (archivées comprises, `includeArchived=true`), ajout, modification
 *   (nom, type), archivage / désarchivage ; suppression seulement si le serveur dit `deletable`
 *   (RG-JRN-07, sinon 422 `GUEST_HAS_ATTENDANCES` traduit).
 * - D-JRN-02 : ouverte depuis l'écran de l'assemblée si `canWrite` ; le serveur reste juge —
 *   403 `HIERARCHIE_SUIVI` → verrou Caleb à la place de la liste, jamais un toast.
 * - Pas de react-query côté mobile : useState + useFocusEffect.
 *
 * D-HL-16 / D-HL-22 (JP 07/12, lot OFF-3, contrat 07_12_2026/04 §6.5) : liste EN CACHE (`assembly.guestsall.{unitId}`)
 * plus les personnes créées sur le téléphone et pas encore acceptées (« (en attente) », ou « Non envoyé — raison »
 * avec « Renvoyer » / « Retirer »). Ajouter marche hors ligne (file `assembly.guest`) ; renommer, archiver,
 * désarchiver, supprimer : EN LIGNE seulement (Q20 — grisés « Disponible avec du réseau », RG-HL-47).
 */
export default function AssemblyGuestsScreen() {
  const { t } = useLanguage();
  const { me } = useAuth();
  const ownerId = me?.id ?? null;
  const net = useNetworkStatus();
  const { unitId, unitName } = useLocalSearchParams<{ unitId: string; unitName?: string }>();
  const localStore = useAssemblyLocal();
  const local = localStore.ownerId && localStore.ownerId === ownerId ? localStore.value : EMPTY_LOCAL;
  const [refreshing, setRefreshing] = useState(false);
  const [lockedByWrite, setLockedByWrite] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [editor, setEditor] = useState<{ guest: AssemblyGuest | null } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const guestsRes = useOfflineResource<AssemblyGuest[]>(
    unitId ? resGuestsAll(unitId) : 'assembly.none',
    ({ timeout }) => listAssemblyGuests(unitId!, true, { timeout }),
    { enabled: !!unitId, maxAgeMs: FRESH.guests, revalidateOnFocus: false },
  );
  const guests = guestsRes.data ?? [];
  const locked = lockedByWrite || guestsRes.refused || !!hierarchyAccessDenied(guestsRes.error);
  const missing = guestsRes.data === null && !guestsRes.loading && !locked;
  const when = offlineDateParams(guestsRes.savedAt);
  const unsent = unitId ? unsentGuests(local, unitId) : [];

  // D-ESS-01 (JP 30/11) : droit Caleb activé depuis le verrou → relecture sans relancer l'app.
  useEntitlementsChanged(() => {
    setLockedByWrite(false);
    void guestsRes.refresh();
  });

  const onRefresh = async () => {
    setRefreshing(true);
    await guestsRes.refresh();
    setRefreshing(false);
  };

  const onError = (e: any, fallback: string) => {
    if (hierarchyAccessDenied(e)) {
      setLockedByWrite(true);
      return;
    }
    notify(t('common.appName'), assemblyErrorMessage(e, t, fallback));
  };

  // Q20 (JP 07/12) : en ligne seulement.
  const onToggleArchive = async (g: AssemblyGuest) => {
    if (!net.online) return;
    setBusyId(g.id);
    try {
      await updateAssemblyGuest(g.id, { archived: !g.archived });
      await guestsRes.refresh();
    } catch (e: any) {
      onError(e, t('errors.updateFailed'));
    } finally {
      setBusyId(null);
    }
  };

  const onDelete = async (g: AssemblyGuest) => {
    if (!net.online) return;
    const ok = await confirmDialog(
      t('common.appName'),
      t('assemblyLife.guests.deleteConfirm', { name: g.displayName }),
      t('common.delete'),
      true,
    );
    if (!ok) return;
    setBusyId(g.id);
    try {
      await deleteAssemblyGuest(g.id);
      notify(t('common.appName'), t('assemblyLife.guests.deleted'));
      await guestsRes.refresh();
    } catch (e: any) {
      onError(e, t('errors.deleteFailed'));
    } finally {
      setBusyId(null);
    }
  };

  const active = guests.filter((g) => !g.archived);
  const archived = guests.filter((g) => g.archived);

  const renderRow = (g: AssemblyGuest, i: number, list: AssemblyGuest[]) => (
    <View key={g.id} style={[styles.row, i < list.length - 1 && styles.rowBorder]}>
      <View style={styles.rowHead}>
        <Text style={[styles.rowName, g.archived && styles.rowNameArchived]} numberOfLines={1}>
          {g.displayName}
        </Text>
        <GuestKindBadge kind={g.kind} />
      </View>
      <Text style={styles.rowMeta}>
        {g.attendanceCount > 0 && g.lastAttendedDate
          ? t('assemblyLife.guests.attendance', {
              count: g.attendanceCount,
              date: fmtIsoDay(g.lastAttendedDate, t),
            })
          : t('assemblyLife.guests.noAttendance')}
      </Text>
      <View style={styles.actions}>
        {busyId === g.id ? (
          <ActivityIndicator color={colors.moss} />
        ) : !net.online ? (
          <Text style={styles.rowMeta}>{t('offline.onlineOnly')}</Text>
        ) : (
          <>
            <Pressable hitSlop={6} onPress={() => setEditor({ guest: g })}>
              <Text style={styles.action}>{t('common.edit')}</Text>
            </Pressable>
            <Pressable hitSlop={6} onPress={() => onToggleArchive(g)}>
              <Text style={styles.action}>
                {g.archived ? t('assemblyLife.guests.unarchive') : t('assemblyLife.guests.archive')}
              </Text>
            </Pressable>
            {g.deletable && (
              <Pressable hitSlop={6} onPress={() => onDelete(g)}>
                <Text style={[styles.action, styles.actionDanger]}>{t('common.delete')}</Text>
              </Pressable>
            )}
          </>
        )}
      </View>
    </View>
  );

  /** D-HL-22 / D-HL-18 (JP 07/12) : personne créée sur le téléphone — en attente, ou refusée (Renvoyer / Retirer). */
  const renderLocal = (g: LocalGuest, i: number, list: LocalGuest[]) => {
    const st = localStatus(g);
    return (
      <View key={g.clientId} style={[styles.row, i < list.length - 1 && styles.rowBorder]}>
        <View style={styles.rowHead}>
          <Text style={styles.rowName} numberOfLines={1}>
            {g.displayName}
          </Text>
          <GuestKindBadge kind={g.kind} />
        </View>
        {st?.kind === 'rejected' ? (
          <>
            <Text style={[styles.rowMeta, styles.rejected]}>
              {t('offline.assembly.notSent', { reason: offlineFailureReason(st.failure, t, 'assembly.guest') })}
            </Text>
            <View style={styles.actions}>
              <Pressable hitSlop={6} onPress={() => void resendLocal('guest', g.clientId)}>
                <Text style={styles.action}>{t('offline.assembly.resend')}</Text>
              </Pressable>
              <Pressable hitSlop={6} onPress={() => void discardLocal('guest', g.clientId)}>
                <Text style={[styles.action, styles.actionDanger]}>{t('offline.assembly.removeGuest')}</Text>
              </Pressable>
            </View>
          </>
        ) : (
          <Text style={styles.rowMeta}>{t('offline.assembly.localDraft')}</Text>
        )}
      </View>
    );
  };

  return (
    <ScreenShell
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.moss} />}
    >
      <View style={styles.headerRow}>
        <Pressable onPress={() => router.back()} hitSlop={10}>
          <Ionicons name="chevron-back" size={22} color={colors.ink2} />
        </Pressable>
      </View>
      <Text style={styles.title}>{t('assemblyLife.guests.manage')}</Text>
      <Text style={styles.subtitle}>
        {unitName ? `${unitName} · ` : ''}
        {t('assemblyLife.guests.manageSub')}
      </Text>

      {missing && (
        <ErrorBanner
          message={net.online ? t('assemblyLife.loadFailed') : t('offline.banner.noData')}
          onRetry={() => void guestsRes.refresh()}
        />
      )}
      {!net.online && !!when && !missing && (
        <Text style={styles.savedAt}>{t('offline.savedAt', { date: t('offline.dateAt', when) })}</Text>
      )}

      {guestsRes.loading && unsent.length === 0 ? (
        <View style={{ marginTop: 50, alignItems: 'center' }}>
          <ActivityIndicator color={colors.moss} />
        </View>
      ) : locked ? (
        <CalebAssemblyLock />
      ) : (
        <>
          <Button
            label={t('assemblyLife.guests.add')}
            onPress={() => setEditor({ guest: null })}
            fullWidth
            height={48}
            style={{ marginTop: 16 }}
            iconLeft={<Ionicons name="add" size={18} color={colors.white} />}
          />

          {unsent.length > 0 && <Card style={styles.listCard}>{unsent.map(renderLocal)}</Card>}

          {active.length === 0 && unsent.length === 0 ? (
            missing ? null : (
              <Card style={styles.emptyCard}>
                <Ionicons name="people-outline" size={26} color={colors.ink3} />
                <Text style={styles.emptyText}>{t('assemblyLife.guests.empty')}</Text>
              </Card>
            )
          ) : active.length > 0 ? (
            <Card style={styles.listCard}>{active.map(renderRow)}</Card>
          ) : null}

          {archived.length > 0 && (
            <>
              <Pressable style={styles.archivedHead} onPress={() => setShowArchived((v) => !v)}>
                <Text style={styles.sectionTitle}>
                  {t('assemblyLife.guests.archived')} · {archived.length}
                </Text>
                <Ionicons name={showArchived ? 'chevron-up' : 'chevron-down'} size={18} color={colors.ink3} />
              </Pressable>
              {showArchived && <Card style={styles.listCard}>{archived.map(renderRow)}</Card>}
            </>
          )}
        </>
      )}

      {!!unitId && (
        <AssemblyGuestEditor
          visible={!!editor}
          unitId={unitId}
          guest={editor?.guest ?? null}
          knownGuests={[
            ...guestChoices(guestsRes.data, local, unitId).map((g) => ({
              id: g.guestId,
              displayName: g.name,
              kind: g.kind,
              pending: g.pending,
            })),
          ]}
          onClose={() => setEditor(null)}
          onSavedLocal={(g) => {
            setEditor(null);
            // Enregistrée sur le téléphone (en attente ci-dessus) ; une fiche du serveur de même nom existe déjà
            // (RG-JRN-02) : même message qu'en ligne.
            notify(
              t('common.appName'),
              t(g.pending ? 'offline.assembly.guestSaved' : 'assemblyLife.errors.GUEST_ALREADY_EXISTS'),
            );
          }}
          onSaved={() => {
            // Modification (en ligne) : la liste du serveur est relue.
            setEditor(null);
            notify(t('common.appName'), t('assemblyLife.guests.saved'));
            void guestsRes.refresh();
          }}
          onLocked={() => setLockedByWrite(true)}
        />
      )}
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center' },
  title: { fontFamily: fonts.serif, fontSize: 26, color: colors.ink, letterSpacing: -0.4, marginTop: 8 },
  subtitle: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3, marginTop: 4, lineHeight: 19 },
  emptyCard: { marginTop: 16, paddingVertical: 30, alignItems: 'center', gap: 10 },
  emptyText: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3, textAlign: 'center', maxWidth: 260 },
  listCard: { marginTop: 14, paddingVertical: 0 },
  row: { paddingHorizontal: 16, paddingVertical: 12, gap: 4 },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: colors.hair },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowName: { flex: 1, fontFamily: fonts.sans, fontSize: 14.5, fontWeight: '600', color: colors.ink },
  rowNameArchived: { color: colors.ink3 },
  rowMeta: { fontFamily: fonts.sans, fontSize: 11.5, color: colors.ink3 },
  actions: { flexDirection: 'row', gap: 18, marginTop: 4, minHeight: 20 },
  action: { fontFamily: fonts.sans, fontSize: 12.5, fontWeight: '600', color: colors.moss },
  actionDanger: { color: colors.clay },
  archivedHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 24 },
  sectionTitle: { fontFamily: fonts.serif, fontSize: 18, color: colors.ink },
  savedAt: { fontFamily: fonts.sans, fontSize: 11.5, color: colors.ink3, marginTop: 10 },
  rejected: { color: colors.clay },
});
