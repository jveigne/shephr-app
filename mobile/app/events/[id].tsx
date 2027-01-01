import React, { useCallback, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Label from '@/components/Label';
import Button from '@/components/Button';
import Field from '@/components/Field';
import ErrorBanner from '@/components/ErrorBanner';
import EventForm from '@/components/EventForm';
import EventCounterFields from '@/components/EventCounterFields';
import EventPreacherField from '@/components/EventPreacherField';
import { EventPendingPill, EventPill, EventSavedAt, EventStatusPills } from '@/components/EventRow';
import { colors, fonts } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { useEventCatalog } from '@/hooks/useEventCatalog';
import { getEvent, setEventToVerify, type EventDoneRequest, type EventResponse } from '@/services/eventsApi';
import { newEventClientId } from '@/services/eventQueue';
import { useNetworkStatus } from '@/services/offline/network';
import { runSync } from '@/services/offline/orchestrator';
import { writeOwned } from '@/services/offline/ownedStore';
import { useOfflineResource } from '@/services/offline/useOfflineResource';
import { touchCacheIndex } from '@/services/offline/lotKit';
import {
  opsForEvent,
  queueEventOp,
  removeEventLocal,
  resendEventLocal,
  useEventsLocal,
  type LocalEventOp,
} from '@/services/offline/eventsLocal';
import {
  DETAIL_MAX_AGE_MS,
  EVENTS_DETAILS_INDEX,
  EVENTS_DETAILS_MAX,
  eventDetailResource,
} from '@/services/offline/eventsCache';
import { eventActionMessage, eventErrorCode } from '@/utils/eventErrors';
import {
  closingPreacher,
  counterDraft,
  EVANGELISM_COUNTERS,
  eventLabel,
  filledCounters,
  fmtEventDates,
  guestsExceedParticipants,
  isEnglishLang,
  overlayEvent,
  todayLocal,
  type PendingEventOp,
} from '@/utils/events';
import { confirmDialog, notify } from '@/utils/dialogs';
import { goBack } from '@/utils/navigation';
import { eventFailureReason } from '@/components/EventQueueBlocks';
import { nodeDisplayName } from '@/utils/countries';

/**
 * Plan 14/10 (§6.3, lot E7) — DÉTAIL D'UN ÉVÈNEMENT et gestes permis par le serveur (contrat §4,
 * boutons dérivés ; aucun droit n'est recalculé ici) :
 * <ul>
 *   <li>« Marquer comme réalisé » / « Annuler » ⇔ `canEdit` et `PLANNED` (D-EVT-02, RG-EVT-06) —
 *       pas avant la date de l'évènement (RG-EVT-05, 422 EVENT_NOT_YET_HELD) ;</li>
 *   <li>« Modifier » / « Supprimer » ⇔ `canEdit` (RG-ACT-06, RG-EVT-04 : l'auteur, ou un dirigeant
 *       dont le périmètre contient le nœud) ; la suppression est un soft delete ;</li>
 *   <li>« À vérifier » ⇔ `canFlag` (dirigeants du périmètre et SECRETARIAT) — RG-ACT-07 :
 *       informatif, l'évènement reste compté.</li>
 * </ul>
 * D-EVT-16 (JP 14/10) : le prédicateur d'un évènement évangélique est mis en évidence sous le
 * titre quand il est renseigné, et se saisit (ou se corrige) à la clôture.
 *
 * <p>D-HL-19 / D-HL-20 (JP 07/12, lot OFF-2, contrat 07_12_2026/04 §5.4) : l'évènement est lu dans le cache
 * `events.detail.{id}` (local d'abord, revalidé en arrière-plan) ; les gestes encore en attente d'envoi sont
 * SUPERPOSÉS à l'affichage (valeurs locales + pastille). « Modifier », « Marquer réalisé », « Annuler » et
 * « Supprimer » sont enregistrés sur le téléphone puis mis en file — droits = `canEdit` en cache, le serveur
 * tranche à l'envoi ; un refus s'affiche ici (« Non envoyé — raison », « Renvoyer » / « Retirer »). « À vérifier »
 * reste EN LIGNE seulement (RG-HL-47).
 */

type Mode = 'detail' | 'edit' | 'done';

const NOTE_MAX = 280;

/** Contexte « évènement ouvert » : un 404 veut dire « supprimé entre-temps ». */
const ON_EVENT = {
  RESOURCE_NOT_FOUND: 'events.errors.eventGone',
  UNAUTHORIZED_ACCESS: 'events.errors.actionDenied',
};

/** Ressource d'un id inutilisable : jamais lue (`enabled` faux). */
const NO_RESOURCE = 'events.detail.none';

export default function EventDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, language } = useLanguage();
  const english = isEnglishLang(language);
  const { me, hasEvents } = useAuth();
  const userId = me?.id ?? null;
  const network = useNetworkStatus();

  const resource = eventDetailResource(id);
  const fetchDetail = useCallback(
    async ({ timeout }: { timeout: number }) => {
      const fresh = await getEvent(id!, { timeout });
      if (userId && resource) void touchCacheIndex(userId, EVENTS_DETAILS_INDEX, resource, EVENTS_DETAILS_MAX);
      return fresh;
    },
    [id, userId, resource],
  );
  const detail = useOfflineResource<EventResponse>(resource ?? NO_RESOURCE, fetchDetail, {
    enabled: hasEvents && !!id && !!resource,
    maxAgeMs: DETAIL_MAX_AGE_MS,
  });
  const server = detail.data;
  const gone = !server && (!resource || eventErrorCode(detail.error) === 'RESOURCE_NOT_FOUND');

  const [view, setView] = useState<Mode>('detail');
  const [busy, setBusy] = useState(false);
  /** Confirmation de la dernière opération (l'app mobile n'a pas de toast). */
  const [flash, setFlash] = useState<string | null>(null);

  // Catalogue (types actifs, nœuds) : requis pour la modification et pour libeller une modification en attente ; en
  // cache (`events.types` / `events.scopes`), « Modifier » s'affiche donc sans attente, même hors ligne.
  const catalog = useEventCatalog(hasEvents ? userId : null);

  // D-HL-19 — gestes de cet évènement gardés sur le téléphone, dans l'ordre de saisie.
  const local = useEventsLocal(userId);
  const ops = useMemo(() => (id ? opsForEvent(local, id) : []), [local, id]);
  const pendingOps = ops.filter((o) => !o.rejected);
  const rejectedOps = ops.filter((o) => o.rejected);
  const shown = useMemo(() => {
    if (!server) return null;
    return overlayEvent(server, pendingOps.map(asPending), {
      types: catalog.types,
      scopes: catalog.scopes?.scopes ?? [],
    });
    // `pendingOps` dérive de `ops` : c'est lui qui porte l'identité stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server, ops, catalog.types, catalog.scopes]);
  const event = shown?.event ?? null;
  const pendingDelete = !!shown?.deleted;
  const lastPending = pendingOps.length > 0 ? pendingOps[pendingOps.length - 1].op : null;

  const onRefresh = async () => {
    void runSync('retry');
    await detail.refresh();
  };

  /** Met un geste en file (D-HL-16) : l'écran ne l'attend pas, la pastille le montre aussitôt. */
  const queue = async (op: LocalEventOp['op'], body: LocalEventOp['body']): Promise<boolean> => {
    if (!event || busy) return false;
    setBusy(true);
    setFlash(null);
    try {
      const kept = await queueEventOp({ clientId: newEventClientId(), eventId: event.id, op, body, title: eventLabel(event, english) });
      if (!kept) notify(t('common.appName'), t('errors.saveFailed'));
      else setFlash(t('offline.events.saved'));
      return kept;
    } catch {
      notify(t('common.appName'), t('errors.saveFailed'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  /** « À vérifier » — EN LIGNE seulement (RG-HL-47) ; la réponse remplace le cache du détail. */
  const toggleFlag = async () => {
    if (!event || busy || !server) return;
    setBusy(true);
    setFlash(null);
    try {
      const saved = await setEventToVerify(event.id, !event.toVerify);
      if (userId && resource) await writeOwned(userId, resource, saved);
      setFlash(saved.toVerify ? t('events.detail.flagged') : t('events.detail.unflagged'));
    } catch (e) {
      notify(t('common.appName'), eventActionMessage(e, t, ON_EVENT));
      if (eventErrorCode(e) === 'RESOURCE_NOT_FOUND') void detail.refresh();
    } finally {
      setBusy(false);
    }
  };

  const onCancelEvent = async () => {
    if (!event) return;
    const ok = await confirmDialog(t('events.detail.cancelTitle'), t('events.detail.cancelConfirm'), t('events.detail.cancel'), true);
    if (ok) void queue('cancel', null);
  };

  const onDelete = async () => {
    if (!event || busy) return;
    const ok = await confirmDialog(
      t('events.detail.deleteTitle'),
      event.counted ? t('events.detail.deleteConfirmCounted') : t('events.detail.deleteConfirm'),
      t('common.delete'),
      true,
    );
    if (!ok) return;
    if (await queue('delete', null)) {
      notify(t('common.appName'), t('offline.events.saved'));
      goBack();
    }
  };

  const onRemoveOp = async (clientId: string) => {
    const r = await removeEventLocal(clientId);
    if (r === 'notYetSent') notify(t('common.appName'), t('offline.events.notYetSent'));
  };

  const header = (
    <View style={styles.headerRow}>
      <Pressable
        onPress={() => (view === 'detail' ? goBack() : setView('detail'))}
        hitSlop={10}
        accessibilityLabel={t('common.back')}
      >
        <Ionicons name="chevron-back" size={22} color={colors.ink2} />
      </Pressable>
    </View>
  );

  // États sans évènement : module absent, chargement (rien sur le téléphone), supprimé, rien de lisible.
  if (!hasEvents || !event) {
    return (
      <ScreenShell withTabBar={false}>
        {header}
        {!hasEvents ? (
          <EmptyState icon="lock-closed-outline" text={t('events.declare.moduleUnavailable')} />
        ) : detail.loading ? (
          <ActivityIndicator color={colors.moss} style={{ marginTop: 60 }} />
        ) : gone ? (
          <EmptyState icon="trash-outline" text={t('events.errors.eventGone')} />
        ) : detail.error ? (
          <ErrorBanner message={eventActionMessage(detail.error, t, ON_EVENT)} onRetry={() => void detail.refresh()} />
        ) : (
          // Hors ligne, jamais ouvert sur ce téléphone.
          <EmptyState icon="cloud-offline-outline" text={t('offline.onlineOnly')} />
        )}
      </ScreenShell>
    );
  }

  const label = eventLabel(event, english);
  // RG-EVT-05 : un évènement programmé ne se clôture qu'une fois sa date (locale) arrivée.
  const notYetHeld = event.eventDate > todayLocal();
  // D-HL-19 : une suppression en attente ferme tous les gestes ; « À vérifier » demande le réseau (RG-HL-47).
  const canClose = event.canEdit && event.status === 'PLANNED' && !pendingDelete;
  const canEdit = event.canEdit && !pendingDelete;

  if (view === 'edit') {
    return (
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScreenShell withTabBar={false}>
          {header}
          <Text style={styles.kicker}>{t('events.detail.editKicker')}</Text>
          <Text style={styles.title}>{label}</Text>
          {catalog.loading ? (
            <ActivityIndicator color={colors.moss} style={{ marginTop: 40 }} />
          ) : catalog.error || !catalog.scopes ? (
            <ErrorBanner message={t('events.declare.loadFailed')} onRetry={catalog.reload} />
          ) : (
            <EventForm
              mode="edit"
              event={event}
              types={catalog.types}
              scopes={catalog.scopes}
              onSaved={() => {
                setFlash(t('offline.events.saved'));
                setView('detail');
              }}
            />
          )}
          <Button
            label={t('common.cancel')}
            variant="ghost"
            onPress={() => setView('detail')}
            fullWidth
            height={46}
            style={{ marginTop: 10 }}
          />
        </ScreenShell>
      </KeyboardAvoidingView>
    );
  }

  if (view === 'done') {
    return (
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScreenShell withTabBar={false}>
          {header}
          <Text style={styles.kicker}>{t('events.detail.markDone')}</Text>
          <Text style={styles.title}>{label}</Text>
          <DoneForm
            event={event}
            onCancel={() => setView('detail')}
            onDone={async (body) => {
              if (await queue('done', body)) setView('detail');
            }}
          />
        </ScreenShell>
      </KeyboardAvoidingView>
    );
  }

  return (
    <ScreenShell
      withTabBar={false}
      refreshControl={<RefreshControl tintColor={colors.moss} refreshing={detail.refreshing} onRefresh={onRefresh} />}
    >
      {header}
      <Text style={styles.kicker}>{t(event.evangelism ? 'events.detail.kickerEvangelism' : 'events.detail.kicker')}</Text>
      <Text style={[styles.title, pendingDelete && styles.struck]}>{label}</Text>
      {!!event.title && <Text style={styles.subtitle}>{event.title}</Text>}
      <View style={styles.pills}>
        {pendingDelete ? <EventPendingPill op="delete" /> : lastPending && <EventPendingPill op={lastPending} />}
        <EventStatusPills event={event} t={t} />
        {event.status === 'DONE' && (
          <EventPill tone={colors.moss} icon="checkmark-circle-outline" text={t('events.status.DONE')} />
        )}
      </View>

      {/* D-EVT-16 (JP 14/10) : le prédicateur en évidence (toujours null hors type évangélique). */}
      {!!event.preacher && (
        <Card variant="tinted" style={styles.preacher}>
          <Ionicons name="mic-outline" size={20} color={colors.moss} />
          <View style={{ flex: 1 }}>
            <Text style={styles.preacherLabel}>{t('events.declare.preacher')}</Text>
            <Text style={styles.preacherName}>{event.preacher}</Text>
          </View>
        </Card>
      )}

      {!!flash && (
        <Card variant="tinted" style={styles.flash}>
          <Ionicons name="checkmark-circle-outline" size={18} color={colors.moss} />
          <Text style={styles.flashText}>{flash}</Text>
        </Card>
      )}

      {/* RG-HL-40 : hors ligne, la date de la version affichée. */}
      <EventSavedAt savedAt={detail.savedAt} />

      {/* D-HL-18 / RG-HL-44 : un geste refusé reste ici, avec sa raison. */}
      {rejectedOps.map((o) => (
        <Card key={o.clientId} variant="paper2" style={styles.rejected}>
          <Text style={styles.rejectedTitle}>{t(`offline.events.kinds.${o.op}`, { title: o.title })}</Text>
          <Text style={styles.rejectedReason}>
            {t('offline.events.notSent', { reason: o.rejected ? eventFailureReason(o.rejected, t) : '' })}
          </Text>
          <View style={styles.rejectedActions}>
            <Pressable onPress={() => void resendEventLocal(o.clientId)} hitSlop={8}>
              <Text style={styles.link}>{t('offline.events.resend')}</Text>
            </Pressable>
            <Pressable onPress={() => void onRemoveOp(o.clientId)} hitSlop={8}>
              <Text style={[styles.link, { color: colors.clay }]}>{t('offline.events.remove')}</Text>
            </Pressable>
          </View>
        </Card>
      ))}

      <Card style={styles.detailCard}>
        {event.customLabel != null && (
          <Row label={t('events.detail.type')} value={t('events.detail.otherType', { name: event.typeName })} />
        )}
        <Row label={t('events.detail.date')} value={fmtEventDates(event, t)} />
        <Row
          label={t('events.detail.scope')}
          value={`${event.scopeName ? nodeDisplayName(event.scopeLevel, event.scopeName, language) : '—'} · ${t(`events.levels.${event.scopeLevel}`)}`}
        />
        <Row label={t('events.declare.place')} value={event.place} />
        <Row label={t('events.declare.participants')} value={event.participants} />
        {/* D-EVT-17 (JP 14/10) : invités, inclus dans les participants ; tout type. */}
        <Row label={t('events.declare.guests')} value={event.guests} />
        {/* D-EVT-15 (JP 14/10) : compteurs d'un type évangélique seulement (null sinon). */}
        {event.evangelism &&
          EVANGELISM_COUNTERS.map((key) => (
            <Row key={key} label={t(`events.declare.${key}`)} value={event[key]} />
          ))}
        <Row label={t('events.declare.note')} value={event.note} />
        <Row label={t('events.detail.author')} value={event.createdByName} last />
      </Card>

      {event.status === 'DONE' && (
        <Text style={styles.hint}>
          {event.counted
            ? event.toVerify
              ? t('events.detail.countedToVerify')
              : t('events.detail.counted')
            : t('events.detail.notCountedHint')}
        </Text>
      )}
      {event.status === 'PLANNED' && <Text style={styles.hint}>{t('events.detail.plannedHint')}</Text>}
      {!event.canEdit && <Text style={styles.hint}>{t('events.detail.readOnly')}</Text>}
      {pendingDelete && <Text style={styles.hint}>{t('offline.events.pendingDelete')}</Text>}

      {/* Gestes : dans l'ordre du cycle de vie, la clôture d'abord */}
      <View style={styles.actions}>
        {canClose && (
          <>
            <Button
              label={t('events.detail.markDone')}
              onPress={() => setView('done')}
              disabled={busy || notYetHeld}
              fullWidth
              height={52}
              iconLeft={<Ionicons name="checkmark-done" size={19} color={colors.white} />}
            />
            {notYetHeld && <Text style={styles.actionHint}>{t('events.detail.notYetHeld')}</Text>}
          </>
        )}
        {canEdit && (
          <Button
            label={t('common.edit')}
            variant="soft"
            onPress={() => {
              setFlash(null);
              setView('edit');
            }}
            disabled={busy}
            fullWidth
            height={48}
            iconLeft={<Ionicons name="create-outline" size={18} color={colors.mossDeep} />}
          />
        )}
        {event.canFlag && !pendingDelete && (
          <>
            <Button
              label={event.toVerify ? t('events.detail.unflag') : t('events.detail.flag')}
              variant="ghost"
              onPress={() => void toggleFlag()}
              disabled={busy || !network.online}
              fullWidth
              height={48}
              iconLeft={<Ionicons name={event.toVerify ? 'flag' : 'flag-outline'} size={17} color={colors.moss} />}
            />
            {!network.online && <Text style={styles.actionHint}>{t('offline.onlineOnly')}</Text>}
          </>
        )}
        {canClose && (
          <Button
            label={t('events.detail.cancel')}
            variant="danger"
            onPress={onCancelEvent}
            disabled={busy}
            fullWidth
            height={48}
          />
        )}
        {canEdit && (
          <Button
            label={t('common.delete')}
            variant="danger"
            onPress={onDelete}
            disabled={busy}
            fullWidth
            height={48}
            iconLeft={<Ionicons name="trash-outline" size={17} color={colors.clay} />}
          />
        )}
      </View>
    </ScreenShell>
  );
}

function Row({
  label,
  value,
  last,
}: {
  label: string;
  value: string | number | null | undefined;
  last?: boolean;
}) {
  const empty = value == null || value === '';
  return (
    <View style={[styles.row, !last && styles.rowBorder]}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, empty && { color: colors.ink3 }]}>{empty ? '—' : String(value)}</Text>
    </View>
  );
}

/**
 * « Marquer comme réalisé » (D-EVT-02, RG-EVT-06) : participants, compteurs évangéliques et note
 * saisis à ce moment — conversions / restaurations / baptêmes pour un type évangélique seulement
 * (D-EVT-15, JP 14/10). Contrat §3.8 : un champ ABSENT garde sa valeur — un compteur vide n'est
 * donc pas envoyé ; la note est préremplie et toujours renvoyée ('' l'efface). D-EVT-16 (JP 14/10) :
 * le prédicateur d'un type évangélique se saisit après coup, prérempli et toujours renvoyé lui
 * aussi ('' l'efface). D-EVT-17 (JP 14/10) : invités ≤ participants s'apprécie sur l'état
 * RÉSULTANT — un compteur vide garde sa valeur stockée, c'est à elle que l'autre se compare.
 */
function DoneForm({
  event,
  onCancel,
  onDone,
}: {
  event: EventResponse;
  onCancel: () => void;
  /** D-HL-16 (JP 07/12) : le corps est mis en file par l'appelant ; l'écran ne l'attend pas. */
  onDone: (body: EventDoneRequest) => Promise<void>;
}) {
  const { t } = useLanguage();
  const [counters, setCounters] = useState(() => counterDraft(event));
  const [preacher, setPreacher] = useState(event.preacher ?? '');
  const [note, setNote] = useState(event.note ?? '');
  const [saving, setSaving] = useState(false);
  const guestsInvalid = guestsExceedParticipants(counters, event);

  const submit = async () => {
    if (saving || guestsInvalid) return;
    setSaving(true);
    try {
      await onDone({
        ...filledCounters(counters, event.evangelism),
        ...closingPreacher(preacher, event.evangelism),
        note: note.trim(),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Text style={styles.intro}>{t('events.detail.markDoneIntro')}</Text>
      <EventPreacherField value={preacher} onChange={setPreacher} evangelism={event.evangelism} />
      <EventCounterFields
        value={counters}
        onChange={setCounters}
        evangelism={event.evangelism}
        guestsInvalid={guestsInvalid}
        autoFocus
      />
      <View style={styles.section}>
        <View style={styles.noteHead}>
          <Label>{t('events.declare.note')}</Label>
          <Text style={styles.counter}>
            {note.length}/{NOTE_MAX}
          </Text>
        </View>
        <Field
          value={note}
          onChangeText={setNote}
          placeholder={t('events.declare.notePlaceholder')}
          maxLength={NOTE_MAX}
          multiline
          style={styles.noteField}
        />
      </View>
      <Button
        label={t('events.detail.markDone')}
        onPress={submit}
        loading={saving}
        disabled={guestsInvalid}
        fullWidth
        height={54}
        style={{ marginTop: 18 }}
        iconLeft={<Ionicons name="checkmark-done" size={19} color={colors.white} />}
      />
      <Button
        label={t('common.cancel')}
        variant="ghost"
        onPress={onCancel}
        fullWidth
        height={46}
        style={{ marginTop: 10 }}
      />
    </>
  );
}

function EmptyState({ icon, text }: { icon: React.ComponentProps<typeof Ionicons>['name']; text: string }) {
  return (
    <Card variant="paper2" style={styles.empty}>
      <Ionicons name={icon} size={26} color={colors.ink3} />
      <Text style={styles.emptyText}>{text}</Text>
    </Card>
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
  subtitle: { fontFamily: fonts.sans, fontSize: 14, color: colors.ink2, marginTop: 4 },
  intro: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3, marginTop: 8, lineHeight: 20 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 10 },
  preacher: { marginTop: 14, paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 10 },
  preacherLabel: { fontFamily: fonts.sans, fontSize: 11.5, color: colors.ink3 },
  preacherName: { fontFamily: fonts.serif, fontSize: 18, color: colors.ink, letterSpacing: -0.2, marginTop: 1 },
  flash: { marginTop: 14, paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  flashText: { flex: 1, fontFamily: fonts.sans, fontSize: 13, color: colors.ink2 },
  detailCard: { marginTop: 16, paddingHorizontal: 16, paddingVertical: 4 },
  row: { paddingVertical: 10, gap: 2 },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: colors.hair },
  rowLabel: { fontFamily: fonts.sans, fontSize: 11.5, color: colors.ink3 },
  rowValue: { fontFamily: fonts.sans, fontSize: 14, color: colors.ink, lineHeight: 20 },
  hint: { marginTop: 10, fontFamily: fonts.sans, fontSize: 12, color: colors.ink3, lineHeight: 17 },
  actions: { marginTop: 20, gap: 10 },
  actionHint: { marginTop: -4, fontFamily: fonts.sans, fontSize: 12, color: colors.ink3, textAlign: 'center' },
  section: { marginTop: 18 },
  noteHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  counter: { fontFamily: fonts.mono, fontSize: 11, color: colors.ink3 },
  noteField: { minHeight: 72, textAlignVertical: 'top' },
  empty: { marginTop: 24, paddingHorizontal: 20, paddingVertical: 24, alignItems: 'center', gap: 10 },
  emptyText: { fontFamily: fonts.sans, fontSize: 13.5, color: colors.ink2, lineHeight: 20, textAlign: 'center' },
  struck: { textDecorationLine: 'line-through', color: colors.ink3 },
  rejected: { marginTop: 14, paddingHorizontal: 14, paddingVertical: 12, borderColor: colors.clay + '59', gap: 4 },
  rejectedTitle: { fontFamily: fonts.sans, fontSize: 13.5, fontWeight: '600', color: colors.ink },
  rejectedReason: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink2, lineHeight: 18 },
  rejectedActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 18, marginTop: 6 },
  link: { fontFamily: fonts.sans, fontSize: 12.5, fontWeight: '600', color: colors.moss },
});

/** Un geste local, vu par `overlayEvent` (sans dépendance du rendu au socle). */
function asPending(o: LocalEventOp): PendingEventOp {
  return { op: o.op, body: o.body as PendingEventOp['body'] };
}
