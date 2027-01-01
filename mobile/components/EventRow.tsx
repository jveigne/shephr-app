import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Card from '@/components/Card';
import { colors, fonts, radii } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import type { EventResponse } from '@/services/eventsApi';
import { counterParts, eventLabel, fmtEventDates, isEnglishLang, isToClose, type CounterKey } from '@/utils/events';
import type { Translate } from '@/utils/meetingReport';
import { useNetworkStatus } from '@/services/offline/network';
import { offlineDateParams } from '@/services/offline/syncStatus';
import { nodeDisplayName } from '@/utils/countries';

/**
 * Plan 14/10 (§6.3) — ligne d'évènement partagée par « Mes actions » (lot E6), l'agenda de
 * l'onglet « Évènements » (lot E7) et la vue du simple membre (D-EVT-14) : libellé (le libellé libre d'un type « Autre » prime), statut,
 * « à vérifier », date(s) · lieu · nœud, prédicateur (D-EVT-16), chiffres saisis. Touchée, elle
 * ouvre le détail (`app/events/[id]`).
 */

/** « 12 octobre 2026 · Place de la Gare · Bruxelles Midi » — vides omis. */
export function eventMetaLine(
  dates: string,
  place: string | null | undefined,
  scopeName: string | null | undefined,
): string {
  return [dates, place, scopeName].filter(Boolean).join(' · ');
}

/**
 * « 40 participants dont 12 invités · 3 conversions · 1 baptême » — seulement ce qui a été saisi
 * (invités inclus dans les participants, D-EVT-17, JP 14/10). Les compteurs évangéliques
 * (D-EVT-15, JP 14/10) sont toujours null pour un type qui ne l'est pas.
 */
export function EventFigures({ counters }: { counters: Partial<Record<CounterKey, number | null>> }) {
  const { t } = useLanguage();
  const parts = counterParts(counters, t);
  if (parts.length === 0) return null;
  return <Text style={styles.rowFigures}>{parts.join(' · ')}</Text>;
}

/**
 * « Prédicateur : Jean Dupont » — D-EVT-16 (JP 14/10) : seulement s'il est renseigné ; toujours
 * null pour un type non évangélique (serveur), jamais envoyé pour un tel type (saisie).
 */
export function EventPreacherLine({ preacher }: { preacher: string | null | undefined }) {
  const { t } = useLanguage();
  if (!preacher) return null;
  return (
    <View style={styles.preacherRow}>
      <Ionicons name="mic-outline" size={13} color={colors.moss} />
      <Text style={styles.preacher} numberOfLines={1}>
        {t('events.mine.preacher', { name: preacher })}
      </Text>
    </View>
  );
}

export function EventPill({
  tone,
  icon,
  text,
}: {
  tone: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  text: string;
}) {
  return (
    <View style={[styles.pill, { backgroundColor: tone + '16', borderColor: tone + '3A' }]}>
      <Ionicons name={icon} size={11} color={tone} />
      <Text style={[styles.pillText, { color: tone }]}>{text}</Text>
    </View>
  );
}

/**
 * Pastilles de statut d'un évènement : rien pour un réalisé (cas courant), « Programmé », « À
 * clôturer » (programmé dont la date est passée, RG-EVT-05) ou « Annulé » ; puis « À vérifier »
 * (RG-ACT-07 : informatif, l'évènement reste compté).
 */
export function EventStatusPills({ event, t }: { event: EventResponse; t: Translate }) {
  return (
    <>
      {event.status === 'PLANNED' &&
        (isToClose(event) ? (
          <EventPill tone={colors.clay} icon="time-outline" text={t('events.agenda.toCloseBadge')} />
        ) : (
          <EventPill tone={colors.earthDeep} icon="calendar-outline" text={t('events.status.PLANNED')} />
        ))}
      {event.status === 'CANCELLED' && (
        <EventPill tone={colors.ink3} icon="close-circle-outline" text={t('events.status.CANCELLED')} />
      )}
      {event.toVerify && <EventPill tone={colors.clay} icon="flag-outline" text={t('events.mine.toVerify')} />}
    </>
  );
}

/** Clé de la pastille d'un geste en attente d'envoi (D-HL-19, JP 07/12). */
export const PENDING_OP_KEY = {
  update: 'offline.events.pendingEdit',
  done: 'offline.events.pendingDone',
  cancel: 'offline.events.pendingCancel',
  delete: 'offline.events.pendingDelete',
} as const;

/** Pastille « … en attente d'envoi » d'un geste mis en file (D-HL-19, JP 07/12, contrat 07_12_2026/04 §5.4). */
export function EventPendingPill({ op }: { op: keyof typeof PENDING_OP_KEY }) {
  const { t } = useLanguage();
  return <EventPill tone={colors.earthDeep} icon="cloud-upload-outline" text={t(PENDING_OP_KEY[op])} />;
}

/**
 * RG-HL-40 (JP 07/12) — hors ligne, la date de la donnée affichée : « Données du {date} ». Rien en ligne ni sans
 * date.
 */
export function EventSavedAt({ savedAt }: { savedAt: string | null }) {
  const { t } = useLanguage();
  const { online } = useNetworkStatus();
  const p = offlineDateParams(savedAt);
  if (online || !p) return null;
  return (
    <View style={styles.savedRow}>
      <Ionicons name="cloud-offline-outline" size={13} color={colors.ink3} />
      <Text style={styles.savedText}>{t('offline.savedAt', { date: t('offline.dateAt', p) })}</Text>
    </View>
  );
}

export function EventRow({
  event,
  mine = false,
  pendingOp = null,
  onPress,
}: {
  event: EventResponse;
  /** D-EVT-14 (JP 14/10) : vue du simple membre — ses propres actions parmi celles de l'assemblée. */
  mine?: boolean;
  /** D-HL-19 (JP 07/12) : dernier geste en attente d'envoi ; une suppression barre la ligne. */
  pendingOp?: keyof typeof PENDING_OP_KEY | null;
  onPress?: () => void;
}) {
  const { t, language } = useLanguage();
  return (
    <Card style={[styles.row, pendingOp === 'delete' && styles.rowDeleted]} onPress={onPress}>
      <View style={styles.rowHead}>
        <Text
          style={[styles.rowTitle, pendingOp === 'delete' && styles.struck]}
          numberOfLines={2}
        >
          {eventLabel(event, isEnglishLang(language))}
        </Text>
        {mine && <EventPill tone={colors.moss} icon="person-outline" text={t('events.mine.ownBadge')} />}
        {pendingOp && <EventPendingPill op={pendingOp} />}
        <EventStatusPills event={event} t={t} />
        {onPress && <Ionicons name="chevron-forward" size={16} color={colors.ink3} style={styles.chevron} />}
      </View>
      {!!event.title && <Text style={styles.rowSub}>{event.title}</Text>}
      <Text style={styles.rowMeta}>
        {eventMetaLine(fmtEventDates(event, t), event.place,
          event.scopeName && nodeDisplayName(event.scopeLevel, event.scopeName, language))}
      </Text>
      <EventPreacherLine preacher={event.preacher} />
      <EventFigures counters={event} />
      {event.status === 'DONE' && !event.evangelism && (
        <Text style={styles.rowNote}>{t('events.mine.notCounted')}</Text>
      )}
    </Card>
  );
}

export const eventRowStyles = StyleSheet.create({
  row: { paddingHorizontal: 14, paddingVertical: 12, borderRadius: radii.md },
  rowHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' },
  rowTitle: {
    flex: 1,
    minWidth: 120,
    fontFamily: fonts.serif,
    fontSize: 16.5,
    color: colors.ink,
    letterSpacing: -0.2,
  },
  rowMeta: { marginTop: 4, fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, lineHeight: 18 },
});

const styles = StyleSheet.create({
  ...eventRowStyles,
  chevron: { marginTop: 2 },
  rowDeleted: { opacity: 0.6 },
  struck: { textDecorationLine: 'line-through' },
  savedRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 8 },
  savedText: { flex: 1, fontFamily: fonts.sans, fontSize: 11.5, color: colors.ink3 },
  rowSub: { marginTop: 2, fontFamily: fonts.sans, fontSize: 13, color: colors.ink2 },
  preacherRow: { marginTop: 4, flexDirection: 'row', alignItems: 'center', gap: 5 },
  preacher: { flex: 1, fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.ink2 },
  rowFigures: { marginTop: 4, fontFamily: fonts.sans, fontSize: 12.5, fontWeight: '600', color: colors.mossSoft },
  rowNote: { marginTop: 4, fontFamily: fonts.sans, fontSize: 11.5, fontStyle: 'italic', color: colors.ink3 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 99,
    borderWidth: 1,
  },
  pillText: { fontFamily: fonts.sans, fontSize: 10.5, fontWeight: '600' },
});
