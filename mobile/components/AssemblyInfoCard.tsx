import React, { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import AppointLeaderSheet from '@/components/AppointLeaderSheet';
import Button from '@/components/Button';
import Card from '@/components/Card';
import Chip from '@/components/Chip';
import { DatePickerModal } from '@/components/DeclarationForm';
import Field from '@/components/Field';
import Label from '@/components/Label';
import { colors, fonts } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import { reportAssemblyStop, stopReportErrorMessage, STOP_REASONS, type AssemblyUnit, type StopReason } from '@/services/assemblyApi';
import { useNetworkStatus } from '@/services/offline/network';
import { offlineDateParams } from '@/services/offline/syncStatus';
import { isoDayToText } from '@/utils/closedOnDate';
import { notify } from '@/utils/dialogs';
import { toLocalDate } from '@/utils/format';
import { fmtIsoDay } from '@/utils/meetingReport';

/**
 * JP 29/12 (contrat 29_12_2026/02 §10.5 et §11.3) — FICHE de l'assemblée affichée : statut, dirigeant principal,
 * co-dirigeants, quartier / équipe / centre, avec la date des dernières données reçues (`savedAt` de la liste gardée) :
 * hors ligne, un changement de dirigeant ou de statut peut ne pas être encore arrivé. L'administration se fait sur le
 * web ; seul un dirigeant peut ici nommer dirigeant un membre de son assemblée (JP 29/12). Un champ absent (serveur antérieur, ville sans quartier ni équipe) n'est pas montré.
 *
 * <p>« Signaler un arrêt » : dirigeant de l'assemblée (`canWrite`), assemblée active, avec du réseau ; c'est un
 * signalement, le statut ne change que si un administrateur le confirme.
 */
export default function AssemblyInfoCard({
  unit,
  savedAt,
  onChanged,
}: {
  unit: AssemblyUnit;
  savedAt: string | null;
  onChanged: () => void;
}) {
  const { t } = useLanguage();
  const net = useNetworkStatus();
  const [open, setOpen] = useState(false);
  const [appointing, setAppointing] = useState(false);
  const [reportedFor, setReportedFor] = useState<string | null>(null);
  if (!unit.status) return null;
  const since = isoDayToText(unit.statusEffectiveDate);
  const when = offlineDateParams(savedAt);
  const coLeaders = unit.coLeaders ?? [];
  const status =
    unit.status === 'ACTIVE'
      ? t('assemblyLife.info.status.ACTIVE')
      : since
        ? t(`assemblyLife.info.statusSince.${unit.status}`, { date: since })
        : t(`assemblyLife.info.status.${unit.status}`);
  const labels: [string, string | null | undefined][] = [
    [t('assemblyLife.info.quartier'), unit.quartierName],
    [t('assemblyLife.info.team'), unit.teamName],
    [t('assemblyLife.info.centre'), unit.centreName],
  ];
  return (
    <Card variant="paper2" style={styles.card}>
      <Line label={t('assemblyLife.info.statusLabel')} value={status} alert={unit.status !== 'ACTIVE'} />
      <Line label={t('assemblyLife.info.principal')} value={unit.principalName ?? t('assemblyLife.info.withoutLeader')} />
      {coLeaders.length > 0 && (
        <Line
          label={t('assemblyLife.info.coLeaders')}
          value={coLeaders
            .map((c, i) => {
              const role = c.coRole === 'AUTRE' ? c.coRoleLabel : c.coRole ? t(`assemblyLife.info.coRoles.${c.coRole}`) : null;
              return `${t('assemblyLife.info.nthLeader', { n: i + 2 })} : ${c.fullName}${role ? ` (${role})` : ''}`;
            })
            .join('\n')}
        />
      )}
      {labels.map(([label, value]) => (value ? <Line key={label} label={label} value={value} /> : null))}
      {!!when && <Text style={styles.savedAt}>{t('offline.savedAt', { date: t('offline.dateAt', when) })}</Text>}

      {unit.canWrite && (
        <Pressable
          onPress={() => setAppointing(true)}
          disabled={!net.online}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityState={{ disabled: !net.online }}
        >
          <Text style={[styles.link, !net.online && styles.linkOff]}>{t('assemblyLife.appoint.title')}</Text>
        </Pressable>
      )}
      <Modal visible={appointing} transparent animationType="fade" onRequestClose={() => setAppointing(false)}>
        {appointing && (
          <AppointLeaderSheet
            unit={unit}
            onClose={() => setAppointing(false)}
            onDone={() => {
              setAppointing(false);
              onChanged();
            }}
          />
        )}
      </Modal>
      {unit.canWrite && unit.status === 'ACTIVE' && (
        <View style={styles.reportRow}>
          {reportedFor === unit.id ? (
            <Text style={styles.savedAt}>{t('assemblyLife.stop.sent')}</Text>
          ) : (
            <Pressable
              onPress={() => setOpen(true)}
              disabled={!net.online}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityState={{ disabled: !net.online }}
            >
              <Text style={[styles.link, !net.online && styles.linkOff]}>{t('assemblyLife.stop.cta')}</Text>
            </Pressable>
          )}
          {!net.online && <Text style={styles.savedAt}>{t('offline.onlineOnly')}</Text>}
        </View>
      )}
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        {open && (
          <StopReportBody
            unit={unit}
            onClose={() => setOpen(false)}
            onSent={() => {
              setOpen(false);
              setReportedFor(unit.id);
            }}
          />
        )}
      </Modal>
    </Card>
  );
}

function Line({ label, value, alert }: { label: string; value: string; alert?: boolean }) {
  return (
    <View style={styles.line}>
      <Text style={styles.lineLabel}>{label}</Text>
      <Text style={[styles.lineValue, alert && { color: colors.clay }]}>{value}</Text>
    </View>
  );
}

function StopReportBody({ unit, onClose, onSent }: { unit: AssemblyUnit; onClose: () => void; onSent: () => void }) {
  const { t } = useLanguage();
  const net = useNetworkStatus();
  const [since, setSince] = useState(() => new Date());
  const [dateOpen, setDateOpen] = useState(false);
  const [reason, setReason] = useState<StopReason | null>(null);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const text = comment.trim();
  const commentMissing = reason === 'AUTRE' && !text;

  const onSubmit = async () => {
    setSending(true);
    try {
      await reportAssemblyStop(unit.id, { sinceDate: toLocalDate(since), reason, comment: text || null });
      onSent();
    } catch (e) {
      notify(t('common.appName'), stopReportErrorMessage(e, t));
    } finally {
      setSending(false);
    }
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
      <Card style={styles.sheet}>
        <Text style={styles.title}>{t('assemblyLife.stop.title')}</Text>
        <Text style={styles.savedAt}>{t('assemblyLife.stop.hint', { unit: unit.name })}</Text>
        <Label style={styles.fieldLabel}>{t('assemblyLife.stop.since')}</Label>
        <Pressable onPress={() => setDateOpen(true)} hitSlop={6} accessibilityRole="button">
          <Text style={styles.link}>{fmtIsoDay(toLocalDate(since), t)}</Text>
        </Pressable>
        <Label style={styles.fieldLabel}>{t('assemblyLife.stop.reason')}</Label>
        <View style={styles.chips}>
          {STOP_REASONS.map((r) => (
            <Chip
              key={r}
              label={t(`assemblyLife.stop.reasons.${r}`)}
              selected={reason === r}
              onPress={() => setReason(reason === r ? null : r)}
            />
          ))}
        </View>
        <Label style={styles.fieldLabel}>{t('assemblyLife.stop.comment')}</Label>
        <Field value={comment} onChangeText={setComment} maxLength={500} multiline style={styles.comment} />
        {commentMissing && <Text style={styles.savedAt}>{t('assemblyLife.stop.commentRequired')}</Text>}
        {!net.online && <Text style={styles.savedAt}>{t('offline.onlineOnly')}</Text>}
        <View style={styles.actions}>
          <Button label={t('common.cancel')} variant="ghost" onPress={onClose} height={46} style={{ flex: 1 }} />
          <Button
            label={t('assemblyLife.stop.submit')}
            onPress={onSubmit}
            loading={sending}
            disabled={sending || commentMissing || !net.online}
            height={46}
            style={{ flex: 1 }}
          />
        </View>
      </Card>
      <DatePickerModal
        visible={dateOpen}
        value={since}
        onClose={() => setDateOpen(false)}
        onChange={(d) => {
          setSince(d);
          setDateOpen(false);
        }}
        title={t('assemblyLife.stop.since')}
        hint={t('assemblyLife.stop.sinceHint')}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  card: { marginTop: 14, padding: 14, gap: 8 },
  line: { flexDirection: 'row', gap: 10 },
  lineLabel: { width: 118, fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, lineHeight: 18 },
  lineValue: { flex: 1, fontFamily: fonts.sans, fontSize: 13, color: colors.ink, lineHeight: 18 },
  savedAt: { fontFamily: fonts.sans, fontSize: 12, color: colors.ink3, lineHeight: 17 },
  reportRow: { marginTop: 4, gap: 4 },
  link: { fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.moss },
  linkOff: { color: colors.ink3 },
  backdrop: { flex: 1, justifyContent: 'center', padding: 20, backgroundColor: 'rgba(20,18,14,0.45)' },
  sheet: { padding: 18 },
  title: { fontFamily: fonts.serif, fontSize: 21, color: colors.ink, marginBottom: 6 },
  fieldLabel: { marginTop: 14, marginBottom: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  comment: { minHeight: 70, textAlignVertical: 'top' },
  actions: { flexDirection: 'row', gap: 10, marginTop: 16 },
});
