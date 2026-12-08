import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator, RefreshControl } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Label from '@/components/Label';
import Button from '@/components/Button';
import ErrorBanner from '@/components/ErrorBanner';
import EventCounters from '@/components/EventCounters';
import EventQueueBlocks from '@/components/EventQueueBlocks';
import { EventRow, EventSavedAt } from '@/components/EventRow';
import { colors, fonts } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { getMyEvents, type EventResponse, type MyEventsResponse, type Page } from '@/services/eventsApi';
import { useNetworkStatus } from '@/services/offline/network';
import { runSync } from '@/services/offline/orchestrator';
import { useOfflineResource } from '@/services/offline/useOfflineResource';
import { pendingOpByEvent, useEventsLocal, useEventsSyncTick } from '@/services/offline/eventsLocal';
import { LIST_MAX_AGE_MS, mineResource } from '@/services/offline/eventsCache';
import { eventActionMessage } from '@/utils/eventErrors';
import { monthLocal } from '@/utils/events';
import { goBack } from '@/utils/navigation';

/**
 * Plan 14/10 (§6.3, lot E6) — « MES ACTIONS » (spec Recensement §6.1) d'un dirigeant, LEADER,
 * SECRETARIAT ou superAdmin, ouvert depuis la saisie (`app/events/declare` : lien d'en-tête et
 * écran de confirmation). En tête, les compteurs du mois et de l'année — mes évènements COMPTÉS
 * (D-EVT-03 : réalisés, d'un type évangélique ; « à vérifier » n'y change rien, RG-ACT-07). Puis
 * ce qui est gardé sur le téléphone (`EventQueueBlocks`) et mes évènements enregistrés, récents en
 * haut, page par page. Ce sont MES évènements (déclarés ou programmés) ; ceux du périmètre se lisent
 * dans l'agenda de l'onglet « Évènements », ouvert d'ici.
 *
 * <p>D-HL-15 / RG-HL-40 (JP 07/12, lot OFF-2, contrat 07_12_2026/04 §5.4) : la 1re page vient du téléphone
 * (`events.mine.{mois}`, aussi rafraîchie par la tâche `events.pack`) puis est revalidée ; « Voir plus » reste en
 * ligne. L'écran se recharge à chaque envoi accepté (`useEventsSyncTick`) ; tirer pour rafraîchir relance aussi les
 * envois (`runSync('retry')`).
 *
 * <p>D-EVT-14 (JP 14/10) : le simple membre n'arrive jamais ici — sa vue « Mes actions » est son
 * onglet « Évènements » (`EventMemberView`), où la saisie le ramène (`router.dismissTo`).
 */
export default function MyEventsScreen() {
  const { t } = useLanguage();
  const { me, hasEvents } = useAuth();
  const userId = me?.id ?? null;
  const network = useNetworkStatus();
  // RG-06 : sans l'abonnement EVENTS, `GET /me` n'est jamais appelé.
  const active = hasEvents && !!userId;
  const month = monthLocal();

  const fetchMine = useCallback(
    ({ timeout }: { timeout: number }) => getMyEvents(month, 0, 20, { timeout }),
    [month],
  );
  const mine = useOfflineResource<MyEventsResponse>(mineResource(month), fetchMine, {
    enabled: active,
    maxAgeMs: LIST_MAX_AGE_MS,
  });
  const data = mine.data;
  const local = useEventsLocal(userId);
  const pendingOps = useMemo(() => pendingOpByEvent(local), [local]);

  // Un envoi de la file vient d'être accepté : la liste serveur le contient désormais.
  const tick = useEventsSyncTick();
  const seenTick = useRef(tick);
  const { refresh } = mine;
  useEffect(() => {
    if (tick === seenTick.current) return;
    seenTick.current = tick;
    void refresh();
  }, [tick, refresh]);

  // Pages suivantes : EN LIGNE, rattachées à la 1re page qu'elles prolongent.
  const stamp = mine.savedAt ?? '';
  const [more, setMore] = useState<{ stamp: string; page: Page<EventResponse>; events: EventResponse[] } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const extra = more && more.stamp === stamp ? more : null;
  const page = extra?.page ?? data?.events ?? null;
  const events = useMemo(() => {
    const base = data?.events.content ?? [];
    if (!extra) return base;
    const seen = new Set(base.map((e) => e.id));
    return [...base, ...extra.events.filter((e) => !seen.has(e.id))];
  }, [data, extra]);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      // Tirer pour rafraîchir relance aussi les envois : c'est le geste naturel « réessayer ».
      void runSync('retry');
      await mine.refresh();
    } finally {
      setRefreshing(false);
    }
  };

  const loadMore = async () => {
    if (!data || !page || page.last || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await getMyEvents(data.month, page.number + 1);
      setMore((prev) => ({
        stamp,
        page: res.events,
        events: [...(prev && prev.stamp === stamp ? prev.events : []), ...res.events.content],
      }));
      setMoreError(false);
    } catch {
      setMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  };

  // Déjà enregistrées côté serveur (rejeu idempotent à venir) : affichées une seule fois.
  const savedClientIds = new Set(events.map((e) => e.clientId));
  const pendingCount = Object.values(local.creates).filter((c) => !savedClientIds.has(c.clientId)).length;
  const loadError = !data && mine.error ? eventActionMessage(mine.error, t) : null;
  const loading = mine.loading;
  const nothingYet = !loading && !!data && events.length === 0 && pendingCount === 0;

  return (
    <ScreenShell
      withTabBar={false}
      refreshControl={
        active ? (
          <RefreshControl tintColor={colors.moss} refreshing={refreshing} onRefresh={onRefresh} />
        ) : undefined
      }
    >
      <View style={styles.headerRow}>
        <Pressable onPress={() => goBack()} hitSlop={10}>
          <Ionicons name="chevron-back" size={22} color={colors.ink2} />
        </Pressable>
      </View>
      <Text style={styles.kicker}>{t('events.declare.kicker')}</Text>
      <Text style={styles.title}>{t('events.mine.title')}</Text>

      {!hasEvents ? (
        <Card variant="paper2" style={styles.empty}>
          <Ionicons name="lock-closed-outline" size={26} color={colors.ink3} />
          <Text style={styles.emptyText}>{t('events.declare.moduleUnavailable')}</Text>
        </Card>
      ) : (
        <>
          {/* Compteurs (spec §6.1) : les miens */}
          <EventCounters
            month={data?.month ?? monthLocal()}
            monthCount={data?.monthCount ?? null}
            yearCount={data?.yearCount ?? null}
          />

          {/* `canDeclareEvents` est toujours vrai ici (`isLeaderRole`) : l'écran de saisie relit
              `canDeclare` côté serveur. */}
          <Button
            label={t('events.declare.title')}
            onPress={() => router.push('/events/declare')}
            fullWidth
            height={50}
            style={{ marginTop: 16 }}
            iconLeft={<Ionicons name="megaphone-outline" size={18} color={colors.white} />}
          />
          {/* `dismissTo` et non `push` : on revient à l'onglet sous la pile (accueil → déclarer →
              mes actions) au lieu d'empiler une seconde barre d'onglets. */}
          <Button
            label={t('events.mine.openAgenda')}
            variant="soft"
            onPress={() => router.dismissTo('/(tabs)/events')}
            fullWidth
            height={46}
            style={{ marginTop: 10 }}
            iconLeft={<Ionicons name="calendar-outline" size={17} color={colors.mossDeep} />}
          />

          {!!loadError && <ErrorBanner message={loadError} onRetry={() => void mine.refresh()} />}
          <EventSavedAt savedAt={mine.savedAt} />

          <EventQueueBlocks savedClientIds={savedClientIds} />

          {/* Mes évènements enregistrés */}
          {loading ? (
            <View style={styles.loadingBox}>
              <ActivityIndicator color={colors.moss} />
            </View>
          ) : !data && !loadError ? (
            // Hors ligne, jamais chargé sur ce téléphone : ce qui est gardé ici s'affiche quand même au-dessus.
            <Card variant="paper2" style={styles.empty}>
              <Ionicons name="cloud-offline-outline" size={26} color={colors.ink3} />
              <Text style={styles.emptyText}>{t('events.mine.offline')}</Text>
            </Card>
          ) : nothingYet ? (
            <Card variant="paper2" style={styles.empty}>
              <Ionicons name="megaphone-outline" size={26} color={colors.ink3} />
              <Text style={styles.emptyText}>{t('events.mine.empty')}</Text>
            </Card>
          ) : (
            events.length > 0 && (
              <View style={styles.block}>
                <Label style={styles.blockLabel}>{t('events.mine.savedTitle')}</Label>
                {/* Lot E7 : une ligne enregistrée s'ouvre — détail, modification, suppression. */}
                {events.map((e) => (
                  <EventRow
                    key={e.id}
                    event={e}
                    pendingOp={pendingOps.get(e.id) ?? null}
                    onPress={() => router.push(`/events/${e.id}`)}
                  />
                ))}
                {!!page && !page.last && (
                  <Button
                    label={network.online ? t('events.mine.loadMore') : t('offline.onlineOnly')}
                    variant="ghost"
                    onPress={loadMore}
                    loading={loadingMore}
                    disabled={!network.online}
                    fullWidth
                    height={46}
                    style={{ marginTop: 6 }}
                  />
                )}
                {moreError && <ErrorBanner message={t('events.mine.loadFailed')} onRetry={loadMore} />}
              </View>
            )
          )}
        </>
      )}
    </ScreenShell>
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
  block: { marginTop: 20, gap: 8 },
  blockLabel: { marginBottom: 0 },
  loadingBox: { marginTop: 40, alignItems: 'center' },
  empty: {
    marginTop: 20,
    paddingHorizontal: 20,
    paddingVertical: 24,
    alignItems: 'center',
    gap: 10,
  },
  emptyText: {
    fontFamily: fonts.sans,
    fontSize: 13.5,
    color: colors.ink2,
    lineHeight: 20,
    textAlign: 'center',
  },
});
