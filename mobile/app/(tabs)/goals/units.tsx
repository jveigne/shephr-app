import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator, RefreshControl } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Label from '@/components/Label';
import { UnitStatusBadge } from '@/components/GoalAggregates';
import { GoalScreenTitle } from '@/components/GoalCards';
import UnitMembersAggregate from '@/components/UnitMembersAggregate';
import { colors, fonts } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { goalName } from '@/utils/goalName';
import { fmtAmount } from '@/utils/format';
import {
  getActiveGoal,
  getMyUnits,
  getUnitDetail,
  type ActiveGoal,
  type UnitPledgeDetail,
  type ZoneUnitStatus,
} from '@/services/goalsApi';
import { useOfflineResource } from '@/services/offline/useOfflineResource';
import { useNetworkStatus } from '@/services/offline/network';
import { useOutbox } from '@/services/offline/outbox';
import { GOALS_ACTIVE_MAX_AGE_MS, GOALS_ACTIVE_RESOURCE } from '@/services/offline/goalsLocal';
import {
  LEAD_AGE_MID,
  leadGoalsUnit,
  leadGoalsUnits,
  useLeadOfflineLine,
  useLeadResource,
} from '@/services/offline/leadCache';

/**
 * « Mes assemblées » — drill-down du dirigeant, en LECTURE SEULE.
 *
 * <p>Palier A3 (JP 14/08), révisé le 16/08 : ouvrir une assemblée n'ouvre plus un écran de saisie
 * (RG-BQ-11 — un dirigeant ne déclare plus pour son assemblée) mais son DÉTAIL : la somme engagée
 * par catégorie, puis le détail nominatif de ses membres (RG-BQ-05).
 *
 * <p>Le statut vient de `GET /goals/me/units`, à la maille PERSONNE : « 7/12 ont soumis », plus un
 * booléen d'assemblée. Si l'appel ne renvoie rien, on retombe sur les assemblées portées par le
 * compte (`me.assemblies`) : mieux vaut une liste sans badge qu'un écran vide.
 *
 * <p>D-HL-37 (JP 08/12, lot OFF-6) : LOCAL D'ABORD — But (`goals.active`, OFF-4), mes assemblées
 * (`lead.goals.units.{année}`, préchargées) et détail déjà ouvert (`lead.details-idx`) ; hors ligne « Données du … »,
 * jamais recalculés ; la relance d'un membre reste en ligne.
 */
export default function MyUnitsScreen() {
  const { t } = useLanguage();
  const { me } = useAuth();
  const { online } = useNetworkStatus();
  const pendingWrites = useOutbox().pending.length > 0;
  const goalRes = useOfflineResource<ActiveGoal>(GOALS_ACTIVE_RESOURCE, ({ timeout }) => getActiveGoal({ timeout }), {
    maxAgeMs: GOALS_ACTIVE_MAX_AGE_MS,
    revalidateOnFocus: false,
  });
  const goal = goalRes.data;
  const year = goal?.currentYear ?? null;
  const unitsRes = useLeadResource<ZoneUnitStatus[]>(
    year != null ? leadGoalsUnits(year) : null,
    ({ timeout }) => getMyUnits(year ?? undefined, { timeout }),
    { maxAgeMs: LEAD_AGE_MID },
  );
  const units = unitsRes.data ?? [];
  const loading = (goalRes.loading || unitsRes.loading) && online;
  const offlineLine = useLeadOfflineLine(goal ? unitsRes : goalRes);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<{ id: string; name: string } | null>(null);
  /**
   * L'appel a été REFUSÉ (403) ou a échoué. Sans ce drapeau, `GET /goals/me/units` — gardé par
   * `requireSubCoordinatorLeader`, qui exclut le superAdmin et les rôles ministère-large — rendait
   * son refus en « Aucune assemblée rattachée à votre compte », un message faux (chantier 16/08).
   */
  const unitsStatus = (unitsRes.error as { response?: { status?: number } } | null)?.response?.status;
  const error: 'denied' | 'failed' | null =
    unitsStatus === 403 ? 'denied' : unitsRes.error && !unitsRes.data && online ? 'failed' : null;

  /** Assemblées portées par le compte, dans l'ordre du backend (principale en tête). */
  const myAssemblies = me?.assemblies ?? [];
  const myUnitIds = new Set(
    myAssemblies.length > 0
      ? myAssemblies.map((a) => a.id)
      : [me?.goalUnitId, ...(me?.goalUnitIds ?? [])].filter(Boolean) as string[],
  );

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled([goalRes.refresh(), unitsRes.refresh()]);
    } finally {
      setRefreshing(false);
    }
  };

  // Une assemblée ouverte : son détail, en lecture (RG-BQ-05).
  if (selected && goal && year != null) {
    return (
      <UnitDetailScreen
        unitId={selected.id}
        unitName={selected.name}
        goal={goal}
        year={year}
        onBack={() => setSelected(null)}
      />
    );
  }

  if (loading) {
    return (
      <ScreenShell>
        <View style={styles.centerBox}>
          <ActivityIndicator color={colors.moss} />
        </View>
      </ScreenShell>
    );
  }

  // Les assemblées du compte d'abord (celles qu'il dirige en propre), puis celles de son sous-arbre.
  const mine = units.filter((u) => myUnitIds.has(u.unitId));
  const others = units.filter((u) => !myUnitIds.has(u.unitId));
  const rows: { unitId: string; unitName: string; localityName: string | null; status?: ZoneUnitStatus }[] =
    units.length > 0
      ? [...mine, ...others].map((u) => ({
          unitId: u.unitId,
          unitName: u.unitName,
          localityName: u.localityName,
          status: u,
        }))
      : myAssemblies.map((a) => ({ unitId: a.id, unitName: a.name, localityName: a.cityName }));

  return (
    <ScreenShell
      refreshControl={
        <RefreshControl tintColor={colors.moss} refreshing={refreshing} onRefresh={onRefresh} />
      }
    >
      <GoalScreenTitle title={t('goals.title')} />
      <View style={styles.viewChip}>
        <Text style={styles.viewChipText}>
          {t('views.badge')} : {t('views.myUnits')}
        </Text>
      </View>

      <View style={styles.sectionRow}>
        <Text style={styles.sectionTitle}>{t('goals.myUnits.title')}</Text>
      </View>
      <Text style={styles.hint}>{t('goals.myUnits.hint')}</Text>
      {!!offlineLine && <Text style={styles.savedAt}>{offlineLine}</Text>}
      {pendingWrites && units.length > 0 && <Text style={styles.savedAt}>{t('offline.lead.pendingNotCounted')}</Text>}

      {rows.length === 0 && error != null ? (
        /* Un refus n'est pas une absence : le dire, plutôt que d'affirmer « aucune assemblée ».
           Le repli sur `me.assemblies` reste prioritaire — c'est de la donnée vraie. */
        <Card variant="paper2" style={styles.errorCard}>
          <View style={styles.errorHead}>
            <Ionicons
              name={error === 'denied' ? 'lock-closed-outline' : 'cloud-offline-outline'}
              size={18}
              color={colors.clay}
            />
            <Text style={styles.errorTitle}>
              {t(error === 'denied' ? 'goalsAgg.deniedTitle' : 'goalsAgg.loadErrorTitle')}
            </Text>
          </View>
          <Text style={styles.errorHint}>
            {t(error === 'denied' ? 'goals.myUnits.deniedHint' : 'goalsAgg.loadErrorHint')}
          </Text>
        </Card>
      ) : rows.length === 0 ? (
        <Text style={styles.empty}>{t('goals.myUnits.empty')}</Text>
      ) : (
        <View style={{ gap: 8, marginTop: 12 }}>
          {rows.map((row) => (
            <Pressable
              key={row.unitId}
              onPress={() => setSelected({ id: row.unitId, name: row.unitName })}
            >
              <Card variant="paper2" style={styles.unitCard}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.unitName}>{row.unitName}</Text>
                  {!!row.localityName && <Text style={styles.unitCity}>{row.localityName}</Text>}
                  {row.status && row.status.totalMembers > 0 && (
                    <Text style={styles.unitCity}>
                      {t('goals.members.submittedRatioLong', {
                        submitted: row.status.submittedMembers,
                        total: row.status.totalMembers,
                      })}
                    </Text>
                  )}
                </View>
                {row.status && <UnitStatusBadge unit={row.status} />}
                <Ionicons name="chevron-forward" size={16} color={colors.ink3} />
              </Card>
            </Pressable>
          ))}
        </View>
      )}

      {year != null && <Text style={styles.footnote}>{t('goals.myUnits.yearNote', { year })}</Text>}
    </ScreenShell>
  );
}

/** Détail d'UNE assemblée : somme engagée par catégorie + détail nominatif de ses membres. */
function UnitDetailScreen({
  unitId,
  unitName,
  goal,
  year,
  onBack,
}: {
  unitId: string;
  unitName: string;
  goal: ActiveGoal;
  year: number;
  onBack: () => void;
}) {
  const { t } = useLanguage();
  const { online } = useNetworkStatus();
  const detailRes = useLeadResource<UnitPledgeDetail[]>(
    leadGoalsUnit(unitId, year),
    ({ timeout }) => getUnitDetail(unitId, year, { timeout }),
    { maxAgeMs: LEAD_AGE_MID, lru: 'details' },
  );
  const detail = detailRes.data;
  const loading = detailRes.loading && online;
  const offlineLine = useLeadOfflineLine(detailRes);

  const currency = goal.defaultCurrency;
  const catByCode = new Map(goal.categories.map((c) => [c.code, c]));

  return (
    <ScreenShell>
      <Pressable onPress={onBack} style={styles.backRow} hitSlop={8}>
        <Ionicons name="chevron-back" size={18} color={colors.mossDeep} />
        <Text style={styles.backRowText}>{t('goals.myUnits.back')}</Text>
      </Pressable>

      <View style={styles.titleRow}>
        <Ionicons name="home-outline" size={22} color={colors.mossSoft} />
        <Text style={styles.title}>{unitName}</Text>
      </View>
      <Text style={styles.hint}>{t('goalsAgg.unitPledgesSub', { year })}</Text>

      <Card variant="paper2" style={styles.detailCard}>
        <Label style={{ marginBottom: 8 }}>{t('goalsAgg.unitPledgesTitle', { name: unitName })}</Label>
        {loading && <ActivityIndicator color={colors.moss} />}
        {!!offlineLine && <Text style={styles.savedAt}>{offlineLine}</Text>}
        {!loading && !!detail && detail.length === 0 && (
          <Text style={styles.empty}>{t('goalsAgg.noPledgeInUnit')}</Text>
        )}
        {!loading && (detail ?? []).map((d) => {
          const cat = catByCode.get(d.categoryCode);
          const pledged = d.unitType === 'CURRENCY'
            ? d.targetAmount != null ? fmtAmount(d.targetAmount, currency) : '—'
            : d.targetCount != null ? `${d.targetCount} ${cat?.unitLabel ?? ''}`.trim() : '—';
          const paid = d.unitType === 'CURRENCY'
            ? fmtAmount(d.achievedAmount ?? 0, currency)
            : `${d.achievedCount ?? 0} ${cat?.unitLabel ?? ''}`.trim();
          return (
            <View key={d.categoryId} style={styles.detailRow}>
              <Text style={styles.unitName}>{goalName(cat, d.categoryCode)}</Text>
              <View style={{ flexDirection: 'row', gap: 16 }}>
                <Text style={styles.unitCity}>{t('goalsAgg.colPledged')} : {pledged}</Text>
                <Text style={styles.unitCity}>{t('goalsAgg.colPaid')} : {paid}</Text>
              </View>
            </View>
          );
        })}
      </Card>

      {/* RG-BQ-05 — le drill-down descend jusqu'au membre. */}
      <UnitMembersAggregate unitId={unitId} year={year} goal={goal} defaultExpanded />
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  savedAt: { fontFamily: fonts.sans, fontSize: 12, color: colors.clay, marginTop: 6 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  title: { flex: 1, fontFamily: fonts.serif, fontSize: 28, color: colors.ink, letterSpacing: -0.4 },
  backRow: { flexDirection: 'row', alignItems: 'center', gap: 2, marginBottom: 6, paddingVertical: 4 },
  backRowText: { fontFamily: fonts.sans, fontSize: 13.5, fontWeight: '600', color: colors.mossDeep },
  viewChip: {
    alignSelf: 'flex-start',
    marginTop: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: colors.mossTint,
  },
  viewChipText: { fontFamily: fonts.sans, fontSize: 11.5, fontWeight: '600', color: colors.mossSoft },
  sectionRow: { flexDirection: 'row', alignItems: 'center', marginTop: 22 },
  sectionTitle: { fontFamily: fonts.serif, fontSize: 18, color: colors.ink },
  hint: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, marginTop: 6, lineHeight: 18 },
  empty: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3, marginTop: 16, lineHeight: 19 },
  errorCard: { paddingHorizontal: 16, paddingVertical: 14, marginTop: 16 },
  errorHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  errorTitle: { fontFamily: fonts.sans, fontSize: 13.5, fontWeight: '700', color: colors.clay, flex: 1 },
  errorHint: { fontFamily: fonts.sans, fontSize: 12, color: colors.ink2, marginTop: 6, lineHeight: 17 },
  unitCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  unitName: { fontFamily: fonts.sans, fontSize: 14.5, fontWeight: '600', color: colors.ink },
  unitCity: { fontFamily: fonts.sans, fontSize: 12, color: colors.ink3, marginTop: 2 },
  detailCard: { marginTop: 16, paddingHorizontal: 16, paddingVertical: 14 },
  detailRow: {
    gap: 3,
    paddingTop: 8,
    marginTop: 8,
    borderTopWidth: 1,
    borderTopColor: 'rgba(42,38,32,0.06)',
  },
  footnote: {
    fontFamily: fonts.sans,
    fontSize: 12,
    color: colors.ink3,
    textAlign: 'center',
    marginTop: 18,
  },
  centerBox: { alignItems: 'center', paddingTop: 80 },
});
