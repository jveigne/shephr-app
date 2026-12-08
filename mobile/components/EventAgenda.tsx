import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import Card from '@/components/Card';
import Button from '@/components/Button';
import ErrorBanner from '@/components/ErrorBanner';
import SelectField from '@/components/SelectField';
import EventPeriodPicker from '@/components/EventPeriodPicker';
import EventQueueBlocks from '@/components/EventQueueBlocks';
import { EventRow, EventSavedAt } from '@/components/EventRow';
import { colors, fonts } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import {
  getMyEvents,
  listEvents,
  type EventListParams,
  type EventResponse,
  type EventScopesResponse,
  type MyEventsResponse,
  type Page,
} from '@/services/eventsApi';
import { useNetworkStatus } from '@/services/offline/network';
import { useOfflineResource } from '@/services/offline/useOfflineResource';
import { touchCacheIndex } from '@/services/offline/lotKit';
import { pendingOpByEvent, useEventsLocal, useEventsSyncTick } from '@/services/offline/eventsLocal';
import {
  EVENTS_LISTS_INDEX,
  EVENTS_LISTS_MAX,
  LIST_MAX_AGE_MS,
  listResource,
  mineResource,
} from '@/services/offline/eventsCache';
import { eventActionMessage } from '@/utils/eventErrors';
import { addDaysLocal, defaultPeriod, monthLocal, periodBounds, todayLocal, type Period } from '@/utils/events';

/**
 * Lot E7 (plan 14/10, §6.3) — AGENDA de l'onglet « Évènements » : trois blocs sur le nœud choisi
 * et son sous-arbre (contrat §3.5, « recettes d'agenda »), plus les évènements de ses ANCÊTRES en
 * lecture — une conférence de ville est visible depuis ses assemblées (recette §9.3 n°4) :
 * <ul>
 *   <li>« À clôturer » : programmés dont la date (locale) est passée — à marquer réalisés ou à
 *       annuler (RG-EVT-05, RG-EVT-06) ;</li>
 *   <li>« À venir » : programmés à partir d'aujourd'hui ;</li>
 *   <li>« Réalisés » : DONE de la période choisie (D-EVT-06 : mois / année / plage).</li>
 * </ul>
 * La période ne filtre que les réalisés : à venir et à clôturer sont des listes d'ACTION, comme
 * `plannedUpcoming` / `toCloseCount` des statistiques. Lecture = géographie du périmètre (D-EVT-07)
 * plus l'assemblée principale du compte (D-EVT-13) ; une ligne ouvre le détail, où le serveur dit
 * ce qu'on peut y faire (`canEdit`, `canFlag`). Vue des dirigeants, LEADER et SECRETARIAT
 * seulement : D-EVT-14 (JP 14/10), le simple membre a sa propre vue (`EventMemberView`), qui
 * reprend `AgendaBlock`.
 */

const ALL = 'all';
const PAGE_SIZE = 20;

export default function EventAgenda({
  scopes,
  refreshKey,
}: {
  scopes: EventScopesResponse;
  /** Change à chaque « tirer pour rafraîchir » ou retour sur l'onglet : recharge les trois blocs. */
  refreshKey: number;
}) {
  const { t } = useLanguage();
  const [nodeKey, setNodeKey] = useState(ALL);
  const [period, setPeriod] = useState<Period>(() => defaultPeriod('year'));

  // Nœud : absent = tout mon périmètre de lecture (contrat §3.5).
  const options = useMemo(
    () => [
      { id: ALL, name: t('events.agenda.allPerimeter') },
      ...scopes.scopes.map((s) => ({
        id: `${s.level}:${s.id}`,
        name: `${t(`events.levels.${s.level}`)} · ${s.name}`,
      })),
    ],
    [scopes.scopes, t],
  );
  const node = scopes.scopes.find((s) => `${s.level}:${s.id}` === nodeKey) ?? null;
  const nodeParams: EventListParams = node ? { scopeLevel: node.level, scopeId: node.id } : {};
  const today = todayLocal();
  const bounds = periodBounds(period);

  // D-HL-19 (JP 07/12) : ce qui est gardé sur le téléphone (programmations, déclarations, gestes refusés) s'affiche
  // en tête ; une ligne déjà reçue du serveur (même `clientId`) n'est pas doublée.
  const [savedClientIds, setSavedClientIds] = useState<ReadonlySet<string>>(() => new Set());
  const onLoaded = useCallback((events: EventResponse[]) => {
    setSavedClientIds((prev) => {
      if (events.every((e) => prev.has(e.clientId))) return prev;
      const next = new Set(prev);
      events.forEach((e) => next.add(e.clientId));
      return next;
    });
  }, []);

  return (
    <>
      <EventQueueBlocks savedClientIds={savedClientIds} />

      {scopes.scopes.length > 1 && (
        <SelectField
          label={t('events.agenda.node')}
          options={options}
          pick={options.find((o) => o.id === nodeKey) ?? options[0]}
          onChange={(o) => setNodeKey(o.id)}
        />
      )}

      <AgendaBlock
        title={t('events.agenda.toClose')}
        sub={t('events.agenda.toCloseSub')}
        tone={colors.clay}
        params={{ ...nodeParams, status: 'PLANNED', to: addDaysLocal(today, -1), order: 'ASC' }}
        empty={t('events.agenda.toCloseEmpty')}
        refreshKey={refreshKey}
        onLoaded={onLoaded}
      />
      <AgendaBlock
        title={t('events.agenda.upcoming')}
        sub={t('events.agenda.upcomingSub')}
        tone={colors.earthDeep}
        params={{ ...nodeParams, status: 'PLANNED', from: today, order: 'ASC' }}
        empty={scopes.canPlan ? t('events.agenda.upcomingEmptyPlanner') : t('events.agenda.upcomingEmpty')}
        refreshKey={refreshKey}
        onLoaded={onLoaded}
      />

      <View style={styles.blockHead}>
        <Text style={styles.blockTitle}>{t('events.agenda.done')}</Text>
      </View>
      <Text style={styles.blockSub}>{t('events.agenda.doneSub')}</Text>
      <EventPeriodPicker value={period} onChange={setPeriod} />
      {bounds ? (
        <AgendaBlock
          params={{ ...nodeParams, status: 'DONE', from: bounds.from, to: bounds.to, order: 'DESC' }}
          tone={colors.moss}
          empty={t('events.agenda.doneEmpty')}
          refreshKey={refreshKey}
          onLoaded={onLoaded}
        />
      ) : (
        <Text style={styles.blockSub}>{t('events.period.chooseValid')}</Text>
      )}
    </>
  );
}

/**
 * Source d'un bloc : la liste d'un nœud (`GET /`, contrat §3.5) ou, avec `'mine'`, MES évènements
 * (`GET /me`, §3.4 — tous statuts et types, récent en haut ; ses compteurs ne servent pas ici, d'où
 * le seul mois LOCAL envoyé, §1.4).
 */
type AgendaSource = EventListParams | 'mine';

/** Ce que garde le cache de la 1re page : une page (`events.list.*`) ou la réponse de « Mes actions » (`events.mine.*`). */
type FirstPage = Page<EventResponse> | MyEventsResponse;

const pageOf = (v: FirstPage | null): Page<EventResponse> | null =>
  !v ? null : 'events' in v ? v.events : v;

function fetchAgendaPage(source: AgendaSource, page: number, month: string): Promise<Page<EventResponse>> {
  return source === 'mine'
    ? getMyEvents(month, page, PAGE_SIZE).then((res) => res.events)
    : listEvents({ ...source, page, size: PAGE_SIZE });
}

/**
 * Un bloc paginé (« Voir plus »). Sans `title`, l'en-tête est porté par l'appelant (bloc
 * « Réalisés », dont le sélecteur de période s'intercale entre le titre et la liste). Partagé avec
 * la vue du simple membre (`EventMemberView`, D-EVT-14), qui marque ses propres lignes (`meId`),
 * liste « Toutes mes actions » (`params="mine"`) et relève les `clientId` reçus (`onLoaded`) pour
 * ne pas doubler une déclaration encore en file.
 *
 * <p>D-HL-15 / RG-HL-40 (JP 07/12, lot OFF-2, contrat 07_12_2026/04 §5.1) : la 1re page vient du téléphone
 * (`events.list.{hash}`, index LRU de 12 listes ; `events.mine.{mois}` pour « mine ») puis est revalidée en
 * arrière-plan ; « Voir plus » (pages suivantes) reste EN LIGNE. Un évènement dont un geste attend porte sa
 * pastille, une suppression en attente le barre (D-HL-19).
 */
export function AgendaBlock({
  title,
  sub,
  tone,
  params,
  empty,
  refreshKey,
  meId,
  onLoaded,
}: {
  title?: string;
  sub?: string;
  tone: string;
  params: AgendaSource;
  empty: string;
  refreshKey: number;
  /** Compte connecté : ses évènements (`createdById`) portent la pastille « Mon action ». */
  meId?: string;
  /** Doit être STABLE (`useCallback`) : il entre dans les dépendances du chargement. */
  onLoaded?: (events: EventResponse[]) => void;
}) {
  const { t } = useLanguage();
  const { me } = useAuth();
  const userId = me?.id ?? null;
  const network = useNetworkStatus();
  const local = useEventsLocal(userId);
  const pendingOps = useMemo(() => pendingOpByEvent(local), [local]);

  // Les paramètres arrivent en objet neuf à chaque rendu : on s'abonne à leur valeur.
  const paramsKey = JSON.stringify(params);
  const month = monthLocal();
  const resource = params === 'mine' ? mineResource(month) : listResource(params);

  const fetchFirst = useCallback(
    async ({ timeout }: { timeout: number }): Promise<FirstPage> => {
      const source = JSON.parse(paramsKey) as AgendaSource;
      if (source === 'mine') return getMyEvents(month, 0, PAGE_SIZE, { timeout });
      const page = await listEvents({ ...source, page: 0, size: PAGE_SIZE }, { timeout });
      if (userId) void touchCacheIndex(userId, EVENTS_LISTS_INDEX, listResource(source), EVENTS_LISTS_MAX);
      return page;
    },
    [paramsKey, month, userId],
  );
  const first = useOfflineResource<FirstPage>(resource, fetchFirst, {
    maxAgeMs: LIST_MAX_AGE_MS,
    revalidateOnFocus: false,
  });
  const firstPage = pageOf(first.data);

  // « Tirer pour rafraîchir », retour sur l'écran, envoi accepté : revalidation (le premier rendu a déjà la sienne).
  const { refresh } = first;
  const tick = useEventsSyncTick();
  const reloadKey = `${refreshKey}#${tick}`;
  const seenKey = useRef(reloadKey);
  useEffect(() => {
    if (seenKey.current === reloadKey) return;
    seenKey.current = reloadKey;
    void refresh();
  }, [reloadKey, refresh]);

  // Pages suivantes (EN LIGNE), rattachées à la 1re page qu'elles prolongent.
  const firstStamp = `${resource}#${first.savedAt ?? ''}`;
  const [more, setMore] = useState<{ stamp: string; page: Page<EventResponse>; events: EventResponse[] } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const extra = more && more.stamp === firstStamp ? more : null;
  const page = extra?.page ?? firstPage;
  const events = useMemo(() => {
    const base = firstPage?.content ?? [];
    if (!extra) return base;
    const seen = new Set(base.map((e) => e.id));
    return [...base, ...extra.events.filter((e) => !seen.has(e.id))];
  }, [firstPage, extra]);

  useEffect(() => {
    if (firstPage) onLoaded?.(firstPage.content);
  }, [firstPage, onLoaded]);

  const loadMore = async () => {
    if (!page || page.last || loadingMore) return;
    const stamp = firstStamp;
    setLoadingMore(true);
    try {
      const res = await fetchAgendaPage(JSON.parse(paramsKey) as AgendaSource, page.number + 1, month);
      setMore((prev) => ({
        stamp,
        page: res,
        events: [...(prev && prev.stamp === stamp ? prev.events : []), ...res.content],
      }));
      setMoreError(null);
      onLoaded?.(res.content);
    } catch (e) {
      setMoreError(eventActionMessage(e, t));
    } finally {
      setLoadingMore(false);
    }
  };

  const error = first.error ? eventActionMessage(first.error, t) : null;

  return (
    <View style={styles.block}>
      {!!title && (
        <>
          <View style={styles.blockHead}>
            <Text style={styles.blockTitle}>{title}</Text>
            {!!page && page.totalElements > 0 && (
              <Text style={[styles.badge, { backgroundColor: tone }]}>{page.totalElements}</Text>
            )}
          </View>
          {!!sub && <Text style={styles.blockSub}>{sub}</Text>}
        </>
      )}

      {first.loading && !firstPage ? (
        <ActivityIndicator color={colors.moss} style={{ marginTop: 14 }} />
      ) : !firstPage ? (
        error ? (
          <ErrorBanner message={error} onRetry={() => void first.refresh()} />
        ) : (
          // Hors ligne, jamais chargée sur ce téléphone.
          <Card variant="paper2" style={[styles.empty, { marginTop: 10 }]}>
            <Ionicons name="cloud-offline-outline" size={20} color={colors.ink3} />
            <Text style={styles.emptyText}>{t('offline.onlineOnly')}</Text>
          </Card>
        )
      ) : (
        <View style={{ opacity: first.refreshing ? 0.6 : 1, gap: 8, marginTop: 10 }}>
          {!!error && network.online && <ErrorBanner message={error} onRetry={() => void first.refresh()} />}
          <EventSavedAt savedAt={first.savedAt} />
          {events.length === 0 ? (
            <Card variant="paper2" style={styles.empty}>
              <Ionicons name="calendar-clear-outline" size={20} color={colors.ink3} />
              <Text style={styles.emptyText}>{empty}</Text>
            </Card>
          ) : (
            events.map((e) => (
              <EventRow
                key={e.id}
                event={e}
                mine={!!meId && e.createdById === meId}
                pendingOp={pendingOps.get(e.id) ?? null}
                onPress={() => router.push(`/events/${e.id}`)}
              />
            ))
          )}
          {!!page && !page.last && (
            <Button
              label={network.online ? t('events.mine.loadMore') : t('offline.onlineOnly')}
              variant="ghost"
              onPress={loadMore}
              loading={loadingMore}
              disabled={!network.online}
              fullWidth
              height={46}
            />
          )}
          {!!moreError && <ErrorBanner message={moreError} onRetry={loadMore} />}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { marginTop: 6 },
  blockHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 22 },
  blockTitle: { fontFamily: fonts.serif, fontSize: 20, color: colors.ink },
  blockSub: { marginTop: 4, fontFamily: fonts.sans, fontSize: 12, color: colors.ink3, lineHeight: 17 },
  badge: {
    minWidth: 22,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 99,
    overflow: 'hidden',
    color: colors.white,
    fontFamily: fonts.sans,
    fontSize: 11.5,
    fontWeight: '700',
    textAlign: 'center',
  },
  empty: { paddingHorizontal: 16, paddingVertical: 16, flexDirection: 'row', alignItems: 'center', gap: 10 },
  emptyText: { flex: 1, fontFamily: fonts.sans, fontSize: 13, color: colors.ink2, lineHeight: 19 },
});
