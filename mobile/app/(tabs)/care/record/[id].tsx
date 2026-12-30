import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { goBack } from '@/utils/navigation';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Label from '@/components/Label';
import Field from '@/components/Field';
import Button from '@/components/Button';
import Chip from '@/components/Chip';
import CalebAssemblyLock from '@/components/CalebAssemblyLock';
import { colors, fonts, radii } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import {
  getRecord,
  listStatuses,
  type MemberCareStatus,
  type MemberCareUnit,
  type MemberRecord,
  type MemberRecordDetail,
} from '@/services/memberCareApi';
import { hierarchyAccessDenied } from '@/services/entitlementsApi';
import { useEntitlementsChanged } from '@/hooks/useEntitlementsChanged';
import { useOfflineResource } from '@/services/offline/useOfflineResource';
import { readOwned, subscribeOwned } from '@/services/offline/ownedStore';
import { touchCacheIndex } from '@/services/offline/lotKit';
import {
  CARE_MAX_AGE,
  CARE_RECORDS_INDEX,
  CARE_RECORDS_MAX,
  CARE_STATUSES,
  CARE_UNITS,
  careRecordResource,
  careRecordsResource,
} from '@/services/offline/care';
import {
  careOverlay,
  careStore,
  discardCareObject,
  overlayRecord,
  resendCareObject,
  saveLocalCareNote,
  saveLocalCareStatus,
} from '@/services/offline/careLocal';
import { notify } from '@/utils/dialogs';
import { fmtDateLong } from '@/utils/format';
import { fmtIsoDay } from '@/utils/meetingReport';
import { offlineFailureReason } from '@/utils/offlineErrors';

/** Nombre de présences affichées avant « Tout afficher ». */
const ATTENDANCE_PREVIEW = 8;

/**
 * Fiche de suivi d'un membre — refonte D-ASM-01 (JP 23/09) : la route porte le **userId** du
 * membre. Statut + historique + note + présences (RG-MCR-10, si ASSEMBLY actif).
 * Écriture (statut, note) uniquement si `record.canEdit` (RG-MCR-08 v2 : DIRIGEANT_UNITE de
 * l'assemblée courante) ; les superviseurs lisent (D-ASM-05). Plus de suppression (RG-MCR-02 v2).
 * D-OFF-06 (JP 27/10) : gratuit sur l'assemblée gratuite du DIRIGEANT_UNITE ; la fiche d'un membre
 * d'une autre assemblée de la chaîne relève de l'offre Caleb — 403 `MODULE_ACCESS_DENIED` /
 * `HIERARCHIE_SUIVI` (lecture ou écriture) → verrou Caleb à la place de la fiche.
 *
 * <p>D-HL-25 (JP 07/12, lot OFF-5, contrat 07_12_2026/04 §8.1) : LOCAL D'ABORD — la fiche gardée
 * (`care.record.{userId}`, LRU de 80) s'affiche tout de suite ; une fiche jamais ouverte se construit depuis sa ligne de
 * la liste gardée (`care.records.{unitId}` — `?unitId=` de la liste, sinon recherche dans les assemblées gardées), sans
 * historique ni présences (« Disponible avec du réseau »). Note et statut sont écrits sur le téléphone puis envoyés par la
 * file (dernier écrivain gagne) ; ils sont superposés à l'affichage avec « en attente » ou, refusés, « Non envoyé » +
 * « Renvoyer » / « Retirer ». `canEdit` = dernière valeur reçue du serveur, qui tranche à l'envoi.
 */
export default function RecordDetailScreen() {
  const { t } = useLanguage();
  const { me } = useAuth();
  const ownerId = me?.id ?? null;
  const params = useLocalSearchParams<{ id: string; unitId?: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const unitHint = typeof params.unitId === 'string' && params.unitId ? params.unitId : null;

  const resource = careRecordResource(id || 'none');
  const detailRes = useOfflineResource<MemberRecordDetail>(
    resource,
    async ({ timeout }) => {
      const d = await getRecord(id, { timeout });
      // §8.1 : les fiches ouvertes sont gardées, au plus 80 (les plus anciennes oubliées).
      if (ownerId) await touchCacheIndex(ownerId, CARE_RECORDS_INDEX, resource, CARE_RECORDS_MAX);
      return d;
    },
    { enabled: !!id, maxAgeMs: CARE_MAX_AGE.record },
  );
  const statusesRes = useOfflineResource<MemberCareStatus[]>(
    CARE_STATUSES,
    ({ timeout }) => listStatuses({ timeout }),
    { maxAgeMs: CARE_MAX_AGE.statuses, revalidateOnFocus: false },
  );
  const statuses = useMemo(() => statusesRes.data ?? [], [statusesRes.data]);

  // Fiche jamais ouverte : sa ligne dans une liste gardée (identité, statut, note), relue à chaque écriture d'une liste.
  const [row, setRow] = useState<{ key: string; record: MemberRecord | null } | null>(null);
  useEffect(() => {
    if (!ownerId || !id) return;
    let active = true;
    const key = `${ownerId}/${id}`;
    const find = async () => {
      let found: MemberRecord | null = null;
      const unitIds: string[] = [];
      if (unitHint) unitIds.push(unitHint);
      const units = await readOwned<MemberCareUnit[]>(ownerId, CARE_UNITS);
      (units?.value ?? []).forEach((u) => {
        if (!unitIds.includes(u.id)) unitIds.push(u.id);
      });
      for (const unitId of unitIds) {
        const list = await readOwned<MemberRecord[]>(ownerId, careRecordsResource(unitId));
        found = (list?.value ?? []).find((r) => r.userId === id) ?? null;
        if (found) break;
      }
      if (active) setRow({ key, record: found });
    };
    void find();
    const unsubscribe = subscribeOwned((o, r) => {
      if (o === ownerId && r.startsWith('care.records.')) void find();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [ownerId, id, unitHint]);
  const rowRecord = row && row.key === `${ownerId}/${id}` ? row.record : null;

  // Fiche affichée : détail gardé, sinon ligne de liste (sans historique).
  const detail: MemberRecordDetail | null =
    detailRes.data ?? (rowRecord ? { record: rowRecord, history: [], attendanceEnabled: false, attendances: [] } : null);
  const partial = !detailRes.data && !!rowRecord;
  const locked = detailRes.refused && !!hierarchyAccessDenied(detailRes.error);

  const local = careStore.use();
  const overlay = useMemo(
    () => (local.ownerId && local.ownerId === ownerId && id ? careOverlay(local.value, id) : null),
    [local, ownerId, id],
  );

  const [pickStatus, setPickStatus] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState('');
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [showAllAttendances, setShowAllAttendances] = useState(false);

  // D-ESS-01 (JP 30/11) : année offerte Caleb activée depuis le verrou → relecture sans relancer l'app.
  useEntitlementsChanged(() => {
    detailRes.refresh().catch(() => {});
  });

  // Une écriture acceptée (plus rien en attente) : l'historique du serveur a changé, la fiche est relue.
  const refreshDetail = detailRes.refresh;
  const wasPending = useRef(false);
  useEffect(() => {
    const pending = !!overlay?.pending;
    if (wasPending.current && !pending && !overlay?.rejected) void refreshDetail();
    wasPending.current = pending;
  }, [overlay, refreshDetail]);

  const onSaveStatus = useCallback(
    async (record: MemberRecord, status: MemberCareStatus) => {
      try {
        await saveLocalCareStatus(record, status, statusNote);
        setStatusNote('');
        setPickStatus(null);
      } catch {
        notify(t('common.appName'), t('errors.saveFailed'));
      }
    },
    [statusNote, t],
  );

  const onSaveNote = useCallback(
    async (record: MemberRecord, note: string) => {
      try {
        // Note vide = effacée côté serveur (UpdateNoteRequest).
        await saveLocalCareNote(record, note);
        setNoteDraft(null);
      } catch {
        notify(t('common.appName'), t('errors.saveFailed'));
      }
    },
    [t],
  );

  const header = (
    <View style={styles.headerRow}>
      <Pressable onPress={() => goBack()} hitSlop={10}>
        <Ionicons name="chevron-back" size={22} color={colors.ink2} />
      </Pressable>
    </View>
  );

  if (!detail && (detailRes.loading || (!!ownerId && row === null))) {
    return (
      <ScreenShell>
        <View style={{ marginTop: 60, alignItems: 'center' }}>
          <ActivityIndicator color={colors.moss} />
        </View>
      </ScreenShell>
    );
  }

  if (locked) {
    return (
      <ScreenShell>
        {header}
        <CalebAssemblyLock />
      </ScreenShell>
    );
  }

  if (!detail) {
    const e: any = detailRes.error;
    const code = e?.response?.status;
    const error = !e
      ? null
      : !e.response
        ? t('offline.care.notOnPhone')
        : code === 404
          ? t('care.notFound')
          : code === 403
            ? t('care.forbidden')
            : (e?.response?.data?.message ?? t('care.loadFailed'));
    return (
      <ScreenShell>
        {header}
        <Card style={styles.emptyCard}>
          <Ionicons name="alert-circle-outline" size={26} color={colors.ink3} />
          <Text style={styles.emptyText}>{error ?? t('care.loadFailed')}</Text>
        </Card>
      </ScreenShell>
    );
  }

  const { history, attendanceEnabled, attendances } = detail;
  const serverRecord = detail.record;
  const record = overlay ? overlayRecord(serverRecord, overlay, statuses) : serverRecord;
  const canEdit = serverRecord.canEdit;
  const effectivePick = pickStatus ?? record.currentStatusId;
  const effectiveNote = noteDraft ?? record.note ?? '';
  const statusChanged = effectivePick !== record.currentStatusId;
  const noteChanged = effectiveNote.trim() !== (record.note ?? '').trim();
  const shownAttendances = showAllAttendances ? attendances : attendances.slice(0, ATTENDANCE_PREVIEW);
  const pickedStatus = statuses.find((s) => s.id === effectivePick) ?? null;
  const rejection = overlay?.rejected ?? null;
  const calebRefused =
    rejection?.failure.code === 'MODULE_ACCESS_DENIED' &&
    rejection.failure.details?.moduleCode === 'HIERARCHIE_SUIVI';

  return (
    <ScreenShell>
      {header}

      <Text style={styles.name}>{record.fullName}</Text>
      {!!record.unitName && <Text style={styles.unit}>{record.unitName}</Text>}
      <View style={[styles.statusPill, { backgroundColor: (record.currentStatusColor || colors.moss) + '20' }]}>
        <View style={[styles.dot, { backgroundColor: record.currentStatusColor || colors.moss }]} />
        <Text style={[styles.statusPillText, { color: record.currentStatusColor || colors.mossSoft }]}>
          {record.currentStatusLabel ?? t('care.noStatus')}
        </Text>
      </View>

      {!canEdit && (
        <View style={styles.readOnly}>
          <Ionicons name="eye-outline" size={15} color={colors.ink3} />
          <Text style={styles.readOnlyText}>{t('care.readOnly')}</Text>
        </View>
      )}

      {overlay?.pending && !rejection && (
        <View style={styles.readOnly}>
          <Ionicons name="cloud-upload-outline" size={15} color={colors.ink3} />
          <Text style={styles.readOnlyText}>{t('offline.care.pending')}</Text>
        </View>
      )}
      {!!rejection && (
        <View style={styles.rejected}>
          <Text style={styles.rejectedText}>
            {t('offline.care.notSent', { reason: offlineFailureReason(rejection.failure, t, 'care.note') })}
          </Text>
          <View style={styles.rejectedActions}>
            <Pressable onPress={() => void resendCareObject(rejection.clientId)} accessibilityRole="button" hitSlop={8}>
              <Text style={styles.rejectedAction}>{t('offline.care.resend')}</Text>
            </Pressable>
            <Pressable onPress={() => void discardCareObject(rejection.clientId)} accessibilityRole="button" hitSlop={8}>
              <Text style={styles.rejectedAction}>{t('offline.care.remove')}</Text>
            </Pressable>
          </View>
          {calebRefused && <CalebAssemblyLock compact />}
        </View>
      )}

      <Card style={styles.infoCard}>
        <InfoRow icon="call-outline" label={t('care.phone')} value={record.phoneNumber} t={t} />
        <InfoRow icon="mail-outline" label={t('care.email')} value={record.email} t={t} />
        {attendanceEnabled && (
          <InfoRow
            icon="calendar-outline"
            label={t('care.lastAttendance')}
            value={record.lastAttendanceDate ? fmtIsoDay(record.lastAttendanceDate, t) : t('care.never')}
            t={t}
          />
        )}
      </Card>

      {/* Note : éditable par le dirigeant d'assemblée, lue par les autres (D-ASM-05). */}
      <Card style={styles.editCard}>
        <Label style={{ marginBottom: 8 }}>{t('care.note')}</Label>
        {canEdit ? (
          <>
            <Field
              value={effectiveNote}
              onChangeText={setNoteDraft}
              placeholder={t('care.notePlaceholder')}
              multiline
              maxLength={1000}
              style={{ minHeight: 80, textAlignVertical: 'top' }}
            />
            {noteChanged && (
              <Button
                label={t('care.saveNote')}
                onPress={() => void onSaveNote(serverRecord, effectiveNote)}
                fullWidth
                height={46}
                style={{ marginTop: 10 }}
              />
            )}
          </>
        ) : record.note ? (
          <Text style={styles.note}>« {record.note} »</Text>
        ) : (
          <Text style={styles.emptyInline}>{t('care.noNote')}</Text>
        )}
      </Card>

      {canEdit && (
        <Card style={styles.editCard}>
          <Label style={{ marginBottom: 10 }}>{t('care.changeStatus')}</Label>
          <View style={styles.chipWrap}>
            {statuses
              .filter((s) => s.active)
              .map((s) => (
                <Chip
                  key={s.id}
                  label={s.label}
                  selected={effectivePick === s.id}
                  onPress={() => setPickStatus(s.id)}
                />
              ))}
          </View>
          {statusChanged && !!pickedStatus && (
            <>
              <Field
                value={statusNote}
                onChangeText={setStatusNote}
                placeholder={t('care.statusNotePlaceholder')}
                multiline
                maxLength={500}
                style={{ minHeight: 70, textAlignVertical: 'top', marginTop: 12 }}
              />
              <Button
                label={t('care.saveStatus')}
                onPress={() => void onSaveStatus(serverRecord, pickedStatus)}
                fullWidth
                height={50}
                style={{ marginTop: 12 }}
              />
            </>
          )}
        </Card>
      )}

      <Text style={styles.sectionTitle}>{t('care.timeline')}</Text>
      {partial ? (
        // D-HL-25 : fiche jamais ouverte, construite depuis la liste gardée — historique et présences demandent le réseau.
        <Text style={styles.emptyInline}>{t('offline.care.historyOnline')}</Text>
      ) : history.length === 0 ? (
        <Text style={styles.emptyInline}>{t('care.noHistory')}</Text>
      ) : (
        <Card style={{ marginTop: 10, paddingVertical: 4 }}>
          {history
            .slice()
            .reverse()
            .map((h, i, arr) => (
              <View key={h.id} style={[styles.histRow, i < arr.length - 1 && styles.histRowBorder]}>
                <View style={styles.histDot} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.histLabel}>
                    {h.oldStatusLabel ? `${h.oldStatusLabel} → ` : ''}
                    {h.newStatusLabel ?? t('care.noStatus')}
                  </Text>
                  <Text style={styles.histDate}>
                    {fmtDateLong(new Date(h.changedAt))}
                    {h.changedByName ? ` · ${t('care.changedBy', { name: h.changedByName })}` : ''}
                  </Text>
                  {!!h.note && <Text style={styles.histNote}>« {h.note} »</Text>}
                </View>
              </View>
            ))}
        </Card>
      )}

      {/* RG-MCR-10 / D-ASM-12 (JP 23/09) : présences seulement si le module ASSEMBLY est actif. */}
      {attendanceEnabled && (
        <>
          <Text style={styles.sectionTitle}>{t('care.attendances')}</Text>
          {attendances.length === 0 ? (
            <Text style={styles.emptyInline}>{t('care.noAttendance')}</Text>
          ) : (
            <Card style={{ marginTop: 10, paddingVertical: 4 }}>
              {shownAttendances.map((a, i, arr) => (
                <View
                  key={a.meetingId}
                  style={[styles.attRow, i < arr.length - 1 && styles.histRowBorder]}
                >
                  <Ionicons name="checkmark-circle-outline" size={17} color={colors.mossSoft} />
                  <Text style={styles.attDate}>{fmtIsoDay(a.meetingDate, t)}</Text>
                  {/* La fiche suit le membre (D-ASM-06) : l'assemblée d'origine est rappelée. */}
                  {a.unitId !== record.unitId && !!a.unitName && (
                    <Text style={styles.attUnit} numberOfLines={1}>{a.unitName}</Text>
                  )}
                </View>
              ))}
              {attendances.length > ATTENDANCE_PREVIEW && (
                <Pressable
                  style={styles.moreBtn}
                  onPress={() => setShowAllAttendances((v) => !v)}
                  hitSlop={6}
                >
                  <Text style={styles.moreText}>
                    {showAllAttendances
                      ? t('care.showLess')
                      : t('care.showAll', { count: attendances.length })}
                  </Text>
                </Pressable>
              )}
            </Card>
          )}
        </>
      )}
    </ScreenShell>
  );
}

function InfoRow({
  icon,
  label,
  value,
  t,
}: {
  icon: any;
  label: string;
  value: string | null;
  t: (k: string) => string;
}) {
  return (
    <View style={styles.infoRow}>
      <Ionicons name={icon} size={17} color={colors.mossSoft} />
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value || t('care.notProvided')}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center' },
  name: { fontFamily: fonts.serif, fontSize: 26, color: colors.ink, letterSpacing: -0.4, marginTop: 8 },
  unit: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3, marginTop: 2 },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    alignSelf: 'flex-start',
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 99,
    marginTop: 10,
  },
  statusPillText: { fontFamily: fonts.sans, fontSize: 12.5, fontWeight: '700' },
  dot: { width: 9, height: 9, borderRadius: 5 },
  readOnly: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10 },
  readOnlyText: { flex: 1, fontFamily: fonts.sans, fontSize: 12, color: colors.ink3, lineHeight: 17 },
  rejected: {
    marginTop: 12,
    padding: 12,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.clay,
    backgroundColor: colors.paper,
    gap: 8,
  },
  rejectedText: { fontFamily: fonts.sans, fontSize: 13, color: colors.clay, lineHeight: 18 },
  rejectedActions: { flexDirection: 'row', gap: 18 },
  rejectedAction: { fontFamily: fonts.sans, fontSize: 13.5, fontWeight: '600', color: colors.moss },
  infoCard: { marginTop: 18, paddingHorizontal: 16, paddingVertical: 14, gap: 12 },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  infoLabel: {
    fontFamily: fonts.sans,
    fontSize: 12,
    color: colors.ink3,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    width: 110,
  },
  infoValue: { flex: 1, fontFamily: fonts.sans, fontSize: 14, color: colors.ink, textAlign: 'right' },
  note: { fontFamily: fonts.serif, fontStyle: 'italic', fontSize: 14, color: colors.mossSoft },
  editCard: { marginTop: 16, paddingHorizontal: 16, paddingVertical: 16 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  sectionTitle: { fontFamily: fonts.serif, fontSize: 18, color: colors.ink, marginTop: 24 },
  emptyInline: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3, fontStyle: 'italic', marginTop: 8 },
  emptyCard: { marginTop: 16, paddingVertical: 30, alignItems: 'center', gap: 10 },
  emptyText: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3, textAlign: 'center', maxWidth: 260, lineHeight: 19 },
  histRow: { flexDirection: 'row', gap: 12, paddingHorizontal: 14, paddingVertical: 14 },
  histRowBorder: { borderBottomWidth: 1, borderBottomColor: 'rgba(42,38,32,0.06)' },
  histDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.mossSoft, marginTop: 5 },
  histLabel: { fontFamily: fonts.sans, fontSize: 13.5, fontWeight: '600', color: colors.ink },
  histDate: { fontFamily: fonts.mono, fontSize: 11, color: colors.ink3, marginTop: 2 },
  histNote: { fontFamily: fonts.serif, fontStyle: 'italic', fontSize: 13, color: colors.mossSoft, marginTop: 4 },
  attRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 12 },
  attDate: { fontFamily: fonts.sans, fontSize: 13.5, color: colors.ink },
  attUnit: { flex: 1, fontFamily: fonts.sans, fontSize: 11.5, color: colors.ink3, textAlign: 'right' },
  moreBtn: { paddingHorizontal: 14, paddingVertical: 12, alignItems: 'center' },
  moreText: { fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.moss },
});
