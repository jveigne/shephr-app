import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator } from 'react-native';
import Card from '@/components/Card';
import { DatePickerModal } from '@/components/DeclarationForm';
import Label from '@/components/Label';
import { EventFigures, EventPill, EventPreacherLine, eventMetaLine, eventRowStyles } from '@/components/EventRow';
import { colors, fonts } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { nodeDisplayName } from '@/utils/countries';
import { useLanguage } from '@/contexts/LanguageContext';
import { useOutbox, type OutboxItem, type SendFailure } from '@/services/offline/outbox';
import { runSync, useSyncRunState } from '@/services/offline/orchestrator';
import {
  createLabel,
  removeEventLocal,
  resendEventLocal,
  sortedCreates,
  useEventsLocal,
  type LocalEventCreate,
  type LocalEventOp,
} from '@/services/offline/eventsLocal';
import { offlineFailureReason, offlineWaitingReason } from '@/utils/offlineErrors';
import { EVENT_ERROR_CODES } from '@/services/eventsApi';
import { closedOn } from '@/utils/closedOnDate';
import { confirmDialog, notify } from '@/utils/dialogs';
import { parseLocalDate, toLocalDate } from '@/utils/format';
import { fmtIsoDay } from '@/utils/meetingReport';

/**
 * Revue OFF-2 (07/12) — raison d'un refus d'Évènements : les codes génériques du module (`RESOURCE_NOT_FOUND`,
 * `UNAUTHORIZED_ACCESS`, `INVALID_SCOPE`, `INVALID_PERIOD`) gardent leur libellé d'Évènements sur les écrans du module,
 * alors que l'espace partagé (`registerFailureNamespace`) ne prend que les `EVENT_*`.
 */
export function eventFailureReason(f: SendFailure, t: (key: string, o?: Record<string, unknown>) => string): string {
  if (f.code && EVENT_ERROR_CODES.includes(f.code)) return t(`events.errors.${f.code}`);
  return offlineFailureReason(f, t, 'events.create');
}

/**
 * Plan 14/10 (§6.3, lot E6), réécrit par D-HL-16 / D-HL-18 / D-HL-19 (JP 07/12, lot OFF-2, contrat 07_12_2026/04
 * §5.4) — les écritures du module GARDÉES SUR LE TÉLÉPHONE, en tête de « Mes actions » (dirigeant : ses évènements ;
 * simple membre : la vue de son assemblée, D-EVT-14), lues dans le magasin local `events.local` et la file générique :
 * <ul>
 *   <li>REFUSÉES par le serveur, avec leur raison — jamais de refus silencieux : « Renvoyer » (même `clientId`) ou
 *       « Retirer » (RG-HL-44) ; les gestes refusés sur un évènement connu (modifier, réalisé…) y figurent aussi ;</li>
 *   <li>EN ATTENTE D'ENVOI (RG-ACT-08) : déjà visibles pour leur auteur, avec la raison de l'attente ; « Retirer »
 *       seulement si l'envoi n'a jamais été tenté (E11). Une déclaration que le serveur a déjà enregistrée (réponse
 *       perdue) n'est montrée qu'une fois : sa ligne enregistrée, reconnue à son `clientId` (`savedClientIds`).</li>
 * </ul>
 */
export default function EventQueueBlocks({
  savedClientIds,
}: {
  /** `clientId` des évènements déjà affichés depuis le serveur. */
  savedClientIds: ReadonlySet<string>;
}) {
  const { t } = useLanguage();
  const { me } = useAuth();
  const userId = me?.id ?? null;
  const local = useEventsLocal(userId);
  const outbox = useOutbox();
  const run = useSyncRunState();
  const queued = new Map<string, OutboxItem>(
    outbox.ownerId === userId ? outbox.pending.map((p) => [p.clientId, p]) : [],
  );

  const creates = sortedCreates(local);
  const rejectedCreates = creates.filter((c) => c.rejected);
  const rejectedOps = Object.values(local.ops).filter((o) => o.rejected);
  const pending = creates.filter((c) => !c.rejected && !savedClientIds.has(c.clientId));

  const onRemove = async (clientId: string) => {
    // JP 29/12 : une saisie refusée est la seule trace de ce qui a été fait — jamais retirée d'un seul appui.
    const refused = !!(local.creates[clientId] ?? local.ops[clientId])?.rejected;
    if (refused && !(await confirmDialog(t('offline.screen.rejectedTitle'), t('offline.screen.dismissConfirm'), t('common.delete'), true))) return;
    const r = await removeEventLocal(clientId);
    if (r === 'notYetSent') notify(t('common.appName'), t('offline.events.notYetSent'));
  };

  return (
    <>
      {rejectedCreates.length + rejectedOps.length > 0 && (
        <View style={styles.block}>
          <Label>{t('events.mine.rejectedTitle')}</Label>
          {rejectedCreates.map((c) => (
            <CreateRow key={c.clientId} item={c} onRemove={() => void onRemove(c.clientId)} />
          ))}
          {rejectedOps.map((o) => (
            <RejectedOpRow key={o.clientId} op={o} onRemove={() => void onRemove(o.clientId)} />
          ))}
        </View>
      )}

      {pending.length > 0 && (
        <View style={styles.block}>
          <View style={styles.blockHead}>
            <Label>{t('events.mine.pendingTitle', { count: pending.length })}</Label>
            {run.running ? (
              <ActivityIndicator size="small" color={colors.moss} />
            ) : (
              <Pressable onPress={() => void runSync('manual')} hitSlop={8}>
                <Text style={styles.link}>{t('events.mine.syncNow')}</Text>
              </Pressable>
            )}
          </View>
          {pending.map((c) => (
            <CreateRow
              key={c.clientId}
              item={c}
              queued={queued.get(c.clientId)}
              onRemove={() => void onRemove(c.clientId)}
            />
          ))}
        </View>
      )}
    </>
  );
}

function CreateRow({
  item,
  queued,
  onRemove,
}: {
  item: LocalEventCreate;
  queued?: OutboxItem;
  onRemove: () => void;
}) {
  const { t, language } = useLanguage();
  const r = item.request;
  const rejected = item.rejected;
  const scopeName = item.scopeName
    && nodeDisplayName(item.scopeLevel ?? r.scopeLevel ?? '', item.scopeName, language);
  // JP 29/12 (contrat 29_12_2026/02 §10.2) : assemblée arrêtée à cette date → la date se corrige ici.
  const closed = !!closedOn(rejected);
  const [dateOpen, setDateOpen] = useState(false);
  // Jamais tenté : « Retirer » possible (E11). Déjà tenté : la file dit pourquoi il attend encore.
  const neverTried = !!queued && queued.attempts === 0 && queued.lastFailure === null && queued.sentChangedAt === null;
  const waiting = queued?.lastFailure && queued.lastFailure.status !== null ? offlineWaitingReason(queued.lastFailure, t) : null;
  return (
    <Card variant="paper2" style={[styles.row, rejected ? styles.rowRejected : styles.rowPending]}>
      <View style={styles.rowHead}>
        <Text style={styles.rowTitle} numberOfLines={2}>
          {createLabel(item)}
        </Text>
        {rejected ? (
          <EventPill tone={colors.clay} icon="alert-circle-outline" text={t('events.mine.rejected')} />
        ) : (
          <EventPill tone={colors.earthDeep} icon="cloud-upload-outline" text={t('offline.events.pending')} />
        )}
      </View>
      <Text style={styles.rowMeta}>{eventMetaLine(fmtIsoDay(r.eventDate, t), r.place, scopeName)}</Text>
      {/* D-EVT-16 (JP 14/10) : `preacher` n'est envoyé que pour un type évangélique. */}
      <EventPreacherLine preacher={r.preacher} />
      {/* D-EVT-15 / D-EVT-17 (JP 14/10) : compteurs évangéliques seulement si le type l'était à la saisie. */}
      <EventFigures counters={item.evangelism ? r : { participants: r.participants, guests: r.guests }} />
      {rejected ? (
        <>
          <Text style={styles.rejectReason}>{t('offline.events.notSent', { reason: eventFailureReason(rejected, t) })}</Text>
          <View style={styles.actions}>
            <Pressable onPress={() => (closed ? setDateOpen(true) : void resendEventLocal(item.clientId))} hitSlop={8}>
              <Text style={styles.link}>{t(closed ? 'offline.closedOn.editDate' : 'offline.events.resend')}</Text>
            </Pressable>
            <Pressable onPress={onRemove} hitSlop={8}>
              <Text style={[styles.link, { color: colors.clay }]}>{t(closed ? 'common.delete' : 'offline.events.remove')}</Text>
            </Pressable>
          </View>
          {closed && (
            <DatePickerModal
              visible={dateOpen}
              value={parseLocalDate(r.eventDate)}
              maxDate={typeof rejected.details?.effectiveDate === 'string' ? rejected.details.effectiveDate : undefined}
              onClose={() => setDateOpen(false)}
              onChange={(d) => {
                setDateOpen(false);
                void resendEventLocal(item.clientId, toLocalDate(d));
              }}
              title={t('offline.closedOn.editDate')}
              hint={eventFailureReason(rejected, t)}
            />
          )}
        </>
      ) : (
        <>
          {!!waiting && <Text style={styles.pendingReason}>{waiting}</Text>}
          {neverTried && (
            <Pressable onPress={onRemove} hitSlop={8} style={styles.actionsEnd}>
              <Text style={[styles.link, { color: colors.clay }]}>{t('offline.events.remove')}</Text>
            </Pressable>
          )}
        </>
      )}
    </Card>
  );
}

function RejectedOpRow({ op, onRemove }: { op: LocalEventOp; onRemove: () => void }) {
  const { t } = useLanguage();
  return (
    <Card variant="paper2" style={[styles.row, styles.rowRejected]}>
      <View style={styles.rowHead}>
        <Text style={styles.rowTitle} numberOfLines={2}>
          {t(`offline.events.kinds.${op.op}`, { title: op.title })}
        </Text>
        <EventPill tone={colors.clay} icon="alert-circle-outline" text={t('events.mine.rejected')} />
      </View>
      {!!op.rejected && (
        <Text style={styles.rejectReason}>{t('offline.events.notSent', { reason: eventFailureReason(op.rejected, t) })}</Text>
      )}
      <View style={styles.actions}>
        <Pressable onPress={() => void resendEventLocal(op.clientId)} hitSlop={8}>
          <Text style={styles.link}>{t('offline.events.resend')}</Text>
        </Pressable>
        <Pressable onPress={onRemove} hitSlop={8}>
          <Text style={[styles.link, { color: colors.clay }]}>{t('offline.events.remove')}</Text>
        </Pressable>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  block: { marginTop: 20, gap: 8 },
  blockHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  link: { fontFamily: fonts.sans, fontSize: 12.5, fontWeight: '600', color: colors.moss },
  ...eventRowStyles,
  rowPending: { borderStyle: 'dashed', borderColor: colors.hairStrong },
  // Argile à 35 % d'opacité (0x59), même procédé que `EventPill` : la palette, sans couleur en dur.
  rowRejected: { borderColor: colors.clay + '59' },
  pendingReason: { marginTop: 6, fontFamily: fonts.sans, fontSize: 12, color: colors.earthDeep, lineHeight: 17 },
  rejectReason: { marginTop: 6, fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink2, lineHeight: 18 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 18, marginTop: 8 },
  actionsEnd: { alignSelf: 'flex-end', marginTop: 8 },
});
