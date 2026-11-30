import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator, RefreshControl } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Button from '@/components/Button';
import ErrorBanner from '@/components/ErrorBanner';
import CalebAssemblyLock from '@/components/CalebAssemblyLock';
import AssemblyGuestEditor, { GuestKindBadge } from '@/components/AssemblyGuestEditor';
import { colors, fonts } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import {
  assemblyErrorMessage,
  deleteAssemblyGuest,
  listAssemblyGuests,
  updateAssemblyGuest,
  type AssemblyGuest,
} from '@/services/assemblyApi';
import { hierarchyAccessDenied } from '@/services/entitlementsApi';
import { useEntitlementsChanged } from '@/hooks/useEntitlementsChanged';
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
 */
export default function AssemblyGuestsScreen() {
  const { t } = useLanguage();
  const { unitId, unitName } = useLocalSearchParams<{ unitId: string; unitName?: string }>();
  const [guests, setGuests] = useState<AssemblyGuest[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [editor, setEditor] = useState<{ guest: AssemblyGuest | null } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!unitId) return;
    setError(null);
    try {
      setGuests(await listAssemblyGuests(unitId, true));
      setLocked(false);
    } catch (e: any) {
      if (hierarchyAccessDenied(e)) {
        setLocked(true);
        return;
      }
      setError(e?.response?.data?.message ?? t('assemblyLife.loadFailed'));
    }
  }, [unitId, t]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      (async () => {
        await load();
        if (active) setLoading(false);
      })();
      return () => {
        active = false;
      };
    }, [load]),
  );
  // D-ESS-01 (JP 30/11) : droit Caleb activé depuis le verrou → relecture sans relancer l'app.
  useEntitlementsChanged(() => {
    void load();
  });

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const onError = (e: any, fallback: string) => {
    if (hierarchyAccessDenied(e)) {
      setLocked(true);
      return;
    }
    notify(t('common.appName'), assemblyErrorMessage(e, t, fallback));
  };

  const onToggleArchive = async (g: AssemblyGuest) => {
    setBusyId(g.id);
    try {
      await updateAssemblyGuest(g.id, { archived: !g.archived });
      await load();
    } catch (e: any) {
      onError(e, t('errors.updateFailed'));
    } finally {
      setBusyId(null);
    }
  };

  const onDelete = async (g: AssemblyGuest) => {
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
      await load();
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

      {!!error && <ErrorBanner message={error} onRetry={load} />}

      {loading ? (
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

          {active.length === 0 ? (
            <Card style={styles.emptyCard}>
              <Ionicons name="people-outline" size={26} color={colors.ink3} />
              <Text style={styles.emptyText}>{t('assemblyLife.guests.empty')}</Text>
            </Card>
          ) : (
            <Card style={styles.listCard}>{active.map(renderRow)}</Card>
          )}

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
          onClose={() => setEditor(null)}
          onSaved={(g) => {
            const wasNew = !editor?.guest;
            setEditor(null);
            notify(t('common.appName'), t(wasNew ? 'assemblyLife.guests.created' : 'assemblyLife.guests.saved'));
            setGuests((list) => [...list.filter((x) => x.id !== g.id), g]);
            void load();
          }}
          onLocked={() => setLocked(true)}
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
});
