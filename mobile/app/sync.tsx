import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Button from '@/components/Button';
import Card from '@/components/Card';
import Label from '@/components/Label';
import OfflineStorageCard from '@/components/OfflineStorageCard';
import { colors, fonts } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { useNetworkStatus } from '@/services/offline/network';
import { dismissRejected, useOutbox, type OutboxSummary, type RejectedItem } from '@/services/offline/outbox';
import { runSync, useSyncRunState } from '@/services/offline/orchestrator';
import { offlineDateParams, useSyncStatus } from '@/services/offline/syncStatus';
import { closedOn } from '@/utils/closedOnDate';
import { confirmDialog } from '@/utils/dialogs';
import { goBack } from '@/utils/navigation';
import { offlineFailureReason, offlineWaitingReason } from '@/utils/offlineErrors';

/**
 * D-HL-11 (JP 07/12, lot OFF-0) — écran « SYNCHRONISATION » / « NON SYNCHRONISÉ » (contrat 07_12_2026/02 §3.8),
 * ouvert par le bandeau global. Dernière mise à jour complète et « Mettre à jour maintenant », session expirée, envois
 * en attente (avec la raison de l'attente), puis les écritures REFUSÉES par le serveur, avec leur raison, jusqu'à ce
 * que la personne les retire : jamais de perte silencieuse.
 *
 * <p>D-HL-15 (JP 07/12, avenant A1, contrat 07_12_2026/04 §2.5) : les anciennes files (déclarations d'action,
 * avancement de l'enseignement) passent par la file générique ; elles s'affichent ici comme le reste.
 */

type T = (key: string, options?: Record<string, unknown>) => string;

/** Libellé d'un élément, avec ses dates (`{{date}}`) déjà mises en forme à la mise en file. */
function summaryText(s: OutboxSummary, t: T): string {
  return t(s.titleKey, s.params);
}

/**
 * JP 29/12 (contrat 29_12_2026/02 §10.2) — où relire une saisie refusée (elle reste lisible même si l'assemblée n'est
 * plus dans la liste de la personne), ou en corriger la date quand l'assemblée était arrêtée ce jour-là. Null : le refus
 * d'une partie seulement (réponses, présents), ou un genre sans écran propre.
 */
function openTarget(r: RejectedItem): { href: Href; editDate: boolean } | null {
  if (r.id !== r.clientId) return null;
  const closed = !!closedOn(r.failure);
  switch (r.kind) {
    case 'assembly.meeting':
      return closed && r.summary.titleKey !== 'offline.assembly.kinds.meetingDelete'
        ? { href: `/(tabs)/assembly/form?id=l-${r.clientId}` as Href, editDate: true }
        : { href: `/(tabs)/assembly/meeting/l-${r.clientId}` as Href, editDate: false };
    case 'events.create':
      return { href: '/events/mine', editDate: false };
    case 'study.pilot':
    case 'study.copy':
      return { href: `/study/local/${r.clientId}` as Href, editDate: false };
    default:
      return null;
  }
}

export default function SyncScreen() {
  const { t } = useLanguage();
  const { me } = useAuth();
  const userId = me?.id ?? null;
  const status = useSyncStatus();
  const network = useNetworkStatus();
  const run = useSyncRunState();
  const outbox = useOutbox();

  const mine = userId !== null && outbox.ownerId === userId;
  const pending = mine ? outbox.pending : [];
  const rejected = mine ? outbox.rejected : [];
  const last = offlineDateParams(status.lastFullSyncAt);

  const onDismiss = async (id: string) => {
    const ok = await confirmDialog(
      t('offline.screen.rejectedTitle'),
      t('offline.screen.dismissConfirm'),
      t('offline.screen.dismiss'),
      true,
    );
    if (ok) await dismissRejected(id);
  };

  return (
    <ScreenShell withTabBar={false}>
      <View style={styles.headerRow}>
        <Pressable onPress={() => goBack()} hitSlop={10} accessibilityRole="button">
          <Ionicons name="chevron-back" size={22} color={colors.ink2} />
        </Pressable>
      </View>
      <Text style={styles.title}>{t('offline.screen.title')}</Text>

      {/* Dernière mise à jour complète */}
      <Card style={styles.card}>
        <Text style={styles.body}>
          {last ? t('offline.screen.lastSync', { date: t('offline.dateAt', last) }) : t('offline.screen.never')}
        </Text>
        <Button
          label={run.running ? t('offline.screen.updating') : t('offline.screen.updateNow')}
          onPress={() => void runSync('manual')}
          disabled={!network.netOnline || run.running}
          loading={run.running}
          fullWidth
          height={46}
          style={styles.button}
        />
        {!network.netOnline ? <Text style={styles.hint}>{t('offline.screen.needsNetwork')}</Text> : null}
      </Card>

      {/* Session expirée (RG-HL-33 : rien n'est perdu, il faut se reconnecter) */}
      {status.sessionExpired ? (
        <Card style={styles.card}>
          <Text style={styles.body}>{t('offline.screen.sessionExpired')}</Text>
          <Button
            label={t('offline.screen.signIn')}
            variant="soft"
            onPress={() => router.push('/(auth)/login')}
            fullWidth
            height={46}
            style={styles.button}
          />
        </Card>
      ) : null}

      <OfflineStorageCard />

      {/* En attente d'envoi */}
      <Label style={styles.section}>{t('offline.screen.pendingTitle')}</Label>
      {pending.length === 0 ? (
        <Text style={styles.muted}>{t('offline.screen.pendingEmpty')}</Text>
      ) : null}
      {pending.map((item) => (
        <Card key={item.clientId} style={styles.item} variant="paper2">
          <Text style={styles.itemTitle}>{summaryText(item.summary, t)}</Text>
          {item.lastFailure && item.lastFailure.status !== null ? (
            <Text style={styles.muted}>
              {t('offline.screen.waitingReason', { reason: offlineWaitingReason(item.lastFailure, t, item.kind) })}
            </Text>
          ) : null}
        </Card>
      ))}

      {/* Non synchronisé */}
      {rejected.length > 0 ? (
        <>
          <Label style={styles.section}>{t('offline.screen.rejectedTitle')}</Label>
          <Text style={styles.muted}>{t('offline.screen.rejectedHint')}</Text>
          {rejected.map((r) => {
            const at = offlineDateParams(r.rejectedAt);
            const open = openTarget(r);
            return (
              <Card key={r.id} style={styles.item}>
                <Text style={styles.itemTitle}>{summaryText(r.summary, t)}</Text>
                <Text style={styles.reason}>
                  {t('offline.screen.reason', { reason: offlineFailureReason(r.failure, t, r.kind) })}
                </Text>
                {r.lines?.map((l, i) => (
                  <Text key={`${l.label}-${i}`} style={styles.line}>
                    {l.label} — {offlineFailureReason({ status: 200, code: l.code, message: null }, t, r.kind)}
                  </Text>
                ))}
                {at ? <Text style={styles.date}>{t('offline.dateAt', at)}</Text> : null}
                <View style={styles.actions}>
                  {open ? (
                    <Button
                      label={t(open.editDate ? 'offline.closedOn.editDate' : 'offline.screen.view')}
                      variant="soft"
                      onPress={() => router.push(open.href)}
                      height={40}
                    />
                  ) : null}
                  <Button
                    label={t(closedOn(r.failure) ? 'common.delete' : 'offline.screen.dismiss')}
                    variant="ghost"
                    onPress={() => void onDismiss(r.id)}
                    height={40}
                  />
                </View>
              </Card>
            );
          })}
        </>
      ) : null}
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center' },
  title: { fontFamily: fonts.serif, fontSize: 28, color: colors.ink, letterSpacing: -0.4, marginTop: 10 },
  card: { marginTop: 16, padding: 16, gap: 10 },
  body: { fontFamily: fonts.sans, fontSize: 14, color: colors.ink, lineHeight: 20 },
  button: { marginTop: 4 },
  hint: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, lineHeight: 18 },
  section: { marginTop: 24, marginBottom: 8 },
  muted: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink2, lineHeight: 19 },
  item: { marginTop: 8, padding: 14, gap: 4 },
  itemTitle: { fontFamily: fonts.sans, fontSize: 14, fontWeight: '600', color: colors.ink },
  reason: { fontFamily: fonts.sans, fontSize: 13, color: colors.clay, lineHeight: 19 },
  line: { fontFamily: fonts.mono, fontSize: 12, color: colors.ink2 },
  date: { fontFamily: fonts.sans, fontSize: 12, color: colors.ink3 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
});
