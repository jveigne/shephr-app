import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  RefreshControl,
  ActivityIndicator,
  Modal,
  TextInput,
} from 'react-native';

import { useLocalSearchParams } from 'expo-router';
import { goBack } from '@/utils/navigation';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Button from '@/components/Button';
import { colors, fonts } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { goalName } from '@/utils/goalName';
import { isSecretariat, MODULE_ROLE_LABELS, type ModuleRole } from '@/services/authApi';
import {
  fetchGoalSubmissionSummary, listUsers, listUnits,
  type AdminUserResponse, type GoalSubmissionSummary, type UnitResponse, type UsersPage,
} from '@/services/adminApi';
import SelectField from '@/components/SelectField';
import {
  fetchMemberGoals,
  getActiveGoal,
  sendMemberReminder,
  unlockMember,
  type ActiveGoal,
  type MemberGoalsResponse,
  type PledgeResponse,
} from '@/services/goalsApi';
import { confirmDialog, notify } from '@/utils/dialogs';
import { useNetworkStatus } from '@/services/offline/network';
import {
  fetchRequestContext,
  type RequestNodeOption,
  type StructureRequestContext,
} from '@/services/structureRequestsApi';
import { useOfflineResource } from '@/services/offline/useOfflineResource';
import { GOALS_ACTIVE_MAX_AGE_MS, GOALS_ACTIVE_RESOURCE } from '@/services/offline/goalsLocal';
import {
  LEAD_AGE_LONG,
  LEAD_AGE_SHORT,
  LEAD_MEMBERS_CONTEXT,
  LEAD_ORG_UNITS,
  leadMembersGoals,
  leadMembersList,
  leadMembersSubmission,
  useLeadOfflineLine,
  useLeadResource,
} from '@/services/offline/leadCache';
import { countryOptions } from '@/utils/countries';

/**
 * Membres (Lot S1 — 21/07) : annuaire du périmètre de la personne connectée. La liste est SCOPÉE
 * côté backend (sous-arbre superviseur + unités visibles) — un membre simple ne voit que lui-même,
 * un dirigeant voit son périmètre. Invitation réservée aux managers (canManageUsers).
 *
 * D-HL-37 (JP 08/12, lot OFF-6) : LOCAL D'ABORD — 1ʳᵉ page de la liste du filtre courant et résumé de soumission
 * gardés à l'ouverture (index LRU `lead.details-idx`), assemblées (`lead.org.units`), contexte des filtres
 * (`lead.members.context`) et fiche objectifs d'un membre déjà ouverte. Hors ligne, un filtre jamais consulté dit
 * « Pas encore enregistré… » ; « Charger plus », relance et déverrouillage restent en ligne.
 */
export default function MembresScreen() {
  const insets = useSafeAreaInsets();
  const { me } = useAuth();
  const { t, language } = useLanguage();
  // Plan FIN §5.3 bis (JP 06/11) : ouvert depuis le Suivi de la ville, l'écran part filtré sur la ville.
  const params = useLocalSearchParams<{ cityId?: string; cityName?: string }>();
  const [presetCity, setPresetCity] = useState<{ id: string; name: string } | null>(() =>
    typeof params.cityId === 'string' && params.cityId
      ? { id: params.cityId, name: typeof params.cityName === 'string' ? params.cityName : '' }
      : null,
  );
  const { online } = useNetworkStatus();
  const [refreshing, setRefreshing] = useState(false);
  // JP 31/07 — tout est filtré et paginé CÔTÉ SERVEUR : la liste peut compter des milliers de
  // personnes, on ne la charge plus d'un bloc pour filtrer en mémoire.
  const [searchInput, setSearchInput] = useState('');   // ce qui est tapé
  const [search, setSearch] = useState('');             // ce qui a été SOUMIS (bouton Rechercher)
  const [nation, setNation] = useState<RequestNodeOption | null>(null);
  const [region, setRegion] = useState<RequestNodeOption | null>(null);
  const [city, setCity] = useState<RequestNodeOption | null>(null);
  // Pages suivantes (« Charger plus », en ligne), rangées sous la ressource de la 1ʳᵉ page : un autre filtre repart à zéro.
  const [more, setMore] = useState<{ key: string; rows: AdminUserResponse[]; page: number; last: boolean } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // JP 31/07 — cliquer sur une personne ouvre SES engagements du But Quinquennal.
  const [openedMember, setOpenedMember] = useState<AdminUserResponse | null>(null);

  // La recherche par noms approchés ignore le filtre géographique (décision JP).
  const placeNodeId = search ? undefined : (presetCity ?? city ?? region ?? nation)?.id;

  // La ville demandée se retrouve dans les sélecteurs nation → région → ville, et se change comme un
  // filtre posé à la main. `placeNodeId` ne bouge pas : pas de second chargement de la liste.
  // Absente du contexte (périmètre de saisie plus étroit que le suivi) : `presetCity` reste, affichée.
  // Une seule fois, à la réception du contexte ; le filtre retiré entre-temps n'est pas rétabli.
  const wantedCityId = useRef(presetCity?.id ?? null);
  const clearPresetCity = () => {
    wantedCityId.current = null;
    setPresetCity(null);
  };
  const applyWantedCity = useCallback((ctx: StructureRequestContext) => {
    const wanted = wantedCityId.current;
    if (!wanted) return;
    wantedCityId.current = null;
    const c = ctx.cities.find((o) => o.id === wanted);
    const r = c && ctx.regions.find((o) => o.id === c.parentId);
    const n = r && ctx.nations.find((o) => o.id === r.parentId);
    if (!c || !r || !n) return;
    setNation(n);
    setRegion(r);
    setCity(c);
    setPresetCity(null);
  }, []);

  const PAGE_SIZE = 30;

  const listResource = leadMembersList(placeNodeId, search);
  const listRes = useLeadResource<UsersPage>(
    listResource,
    ({ timeout }) => listUsers({ size: PAGE_SIZE, page: 0, placeNodeId, search: search || undefined }, { timeout }),
    { maxAgeMs: LEAD_AGE_SHORT, lru: 'details' },
  );
  const unitsRes = useLeadResource<UnitResponse[]>(
    LEAD_ORG_UNITS,
    ({ timeout }) => listUnits({}, { timeout }),
    { maxAgeMs: LEAD_AGE_LONG, revalidateOnFocus: false },
  );
  const contextRes = useLeadResource<StructureRequestContext>(
    LEAD_MEMBERS_CONTEXT,
    ({ timeout }) => fetchRequestContext({ timeout }),
    { maxAgeMs: LEAD_AGE_LONG, revalidateOnFocus: false },
  );
  // JP 14/08 — « X / Y ont soumis », sur tout le périmètre filtré (pas sur les lignes chargées).
  const submissionRes = useLeadResource<GoalSubmissionSummary>(
    leadMembersSubmission(placeNodeId, search),
    ({ timeout }) => fetchGoalSubmissionSummary({ placeNodeId, search: search || undefined }, { timeout }),
    { maxAgeMs: LEAD_AGE_SHORT, lru: 'details' },
  );
  const context = contextRes.data;
  const submission = submissionRes.data;
  const units = useMemo(() => unitsRes.data ?? [], [unitsRes.data]);
  const firstPage = listRes.data;
  const extra = more && more.key === listResource ? more : null;
  const users = useMemo(
    () => [...(firstPage?.content ?? []), ...(extra?.rows ?? [])],
    [firstPage, extra],
  );
  const last = extra ? extra.last : firstPage ? (firstPage.last ?? firstPage.content.length < PAGE_SIZE) : true;
  const loading = listRes.loading && online;
  const offlineLine = useLeadOfflineLine(listRes);

  // Ville demandée : appliquée une fois, dès que le contexte (gardé ou reçu) est là.
  useEffect(() => {
    if (context) applyWantedCity(context);
  }, [context, applyWantedCity]);

  /** Page suivante — le serveur pagine, on empile (en ligne seulement). */
  const loadMore = async () => {
    if (last || loadingMore || !online) return;
    setLoadingMore(true);
    const key = listResource;
    try {
      const next = (extra?.page ?? 0) + 1;
      const res = await listUsers({ size: PAGE_SIZE, page: next, placeNodeId, search: search || undefined });
      setMore((prev) => ({
        key,
        rows: [...(prev && prev.key === key ? prev.rows : []), ...res.content],
        page: next,
        last: res.last ?? res.content.length < PAGE_SIZE,
      }));
    } catch {
      setMore((prev) => (prev && prev.key === key ? { ...prev, last: true } : { key, rows: [], page: 0, last: true }));
    } finally {
      setLoadingMore(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    setMore(null);
    try {
      await Promise.allSettled([listRes.refresh(), unitsRes.refresh(), contextRes.refresh(), submissionRes.refresh()]);
    } finally {
      setRefreshing(false);
    }
  };

  const unitName = useMemo(() => {
    const map = new Map(units.map((u) => [u.id, u.name]));
    return (u: AdminUserResponse) => {
      const id = u.goalUnitId ?? u.donationUnitId;
      return id ? map.get(id) ?? null : null;
    };
  }, [units]);

  // Le serveur filtre, trie et pagine : on affiche ce qu'il renvoie, dans son ordre (la
  // pertinence prime sur l'alphabétique quand une recherche approchée est active).
  const rows = users;

  if (loading) {
    return (
      <ScreenShell withTabBar={false}>
        <View style={{ alignItems: 'center', paddingTop: 80 }}>
          <ActivityIndicator color={colors.moss} />
        </View>
      </ScreenShell>
    );
  }

  return (
    <ScreenShell
      withTabBar={false}
      paddingTop={insets.top ? 4 : 16}
      refreshControl={<RefreshControl tintColor={colors.moss} refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <View style={styles.headerRow}>
        <Pressable onPress={() => goBack()} hitSlop={10}>
          <Ionicons name="arrow-back" size={24} color={colors.ink2} />
        </Pressable>
        <Text style={styles.title}>{t('membres.title')}</Text>
      </View>
      <Text style={styles.subtitle}>{t('membres.subtitle')}</Text>
      {!!offlineLine && <Text style={styles.savedAt}>{offlineLine}</Text>}

      {presetCity && !search && (
        <View style={styles.presetRow}>
          <Text style={styles.presetText} numberOfLines={1}>
            {t('membres.cityFilter', { city: presetCity.name })}
          </Text>
          <Pressable onPress={clearPresetCity} hitSlop={10} accessibilityLabel={t('membres.clearSearch')}>
            <Ionicons name="close" size={16} color={colors.mossDeep} />
          </Pressable>
        </View>
      )}

      {/* Filtre géographique — nation → région → ville. Il est IGNORÉ pendant une recherche
          par nom : on cherche une personne où qu'elle soit (décision JP 31/07). */}
      {context && (
        <View style={{ opacity: search ? 0.45 : 1 }} pointerEvents={search ? 'none' : 'auto'}>
          <SelectField
            label={t('join.pickNation')}
            options={countryOptions(context.nations, language)}
            pick={nation}
            onChange={(n) => { clearPresetCity(); setNation(n); setRegion(null); setCity(null); }}
          />
          <SelectField
            label={t('join.pickRegion')}
            options={nation ? context.regions.filter((r) => r.parentId === nation.id) : []}
            pick={region}
            onChange={(r) => { setRegion(r); setCity(null); }}
            disabled={!nation}
          />
          <SelectField
            label={t('join.pickCity')}
            options={region ? context.cities.filter((c) => c.parentId === region.id) : []}
            pick={city}
            onChange={setCity}
            disabled={!region}
          />
        </View>
      )}

      {/* Recherche par noms approchés : déclenchée par le bouton, pas à la frappe. */}
      <View style={styles.searchBox}>
        <Ionicons name="search" size={16} color={colors.ink3} />
        <TextInput
          value={searchInput}
          onChangeText={setSearchInput}
          style={styles.searchInput}
          placeholder={t('membres.searchPlaceholder')}
          placeholderTextColor={colors.ink3}
          autoCapitalize="none"
          returnKeyType="search"
          onSubmitEditing={() => setSearch(searchInput.trim())}
        />
      </View>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
        <Button
          label={t('membres.searchAction')}
          onPress={() => setSearch(searchInput.trim())}
          style={{ flex: 1 }}
          height={44}
        />
        {search.length > 0 && (
          <Button
            label={t('membres.clearSearch')}
            variant="soft"
            height={44}
            onPress={() => { setSearchInput(''); setSearch(''); }}
          />
        )}
      </View>

      {/* JP 15/09 — L'INVITATION EST SUPPRIMÉE, pas masquée. Elle était neutralisée depuis le
          31/07 (`{false && …}`) « pour être rouverte sans travail » ; la décision est désormais
          arrêtée : on crée un compte et on se rattache directement à une assemblée (inscription
          libre + demande de rattachement ou code d'adhésion). L'écran `app/invite.tsx` et
          l'activation par code `(auth)/activate.tsx` ont été supprimés avec ce bouton. */}

      <View style={styles.countRow}>
        <Text style={styles.count}>{t('membres.count', { count: rows.length })}</Text>
        {submission != null && submission.total > 0 && (
          <Text style={styles.submittedCounter}>
            {t('membres.submittedCounter', {
              submitted: submission.submitted,
              total: submission.total,
            })}
          </Text>
        )}
      </View>

      <View style={{ gap: 8 }}>
        {rows.map((u) => {
          const role: ModuleRole | null = u.goalRole ?? u.donationRole;
          const unit = unitName(u);
          return (
            <Card key={u.id} style={styles.itemCard} onPress={() => setOpenedMember(u)}>
              <View style={styles.avatar}>
                <Text style={styles.avatarText}>
                  {u.fullName.split(' ').filter(Boolean).slice(0, 2).map((s) => s[0]?.toUpperCase() ?? '').join('')}
                </Text>
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.itemName} numberOfLines={1}>{u.fullName}</Text>
                <Text style={styles.itemMeta} numberOfLines={1}>
                  {u.superAdmin ? 'Super Admin' : role ? MODULE_ROLE_LABELS[role] : t('membres.roleMember')}
                  {unit ? ` · ${unit}` : ''}
                </Text>
              </View>
              {/* RG-BQ-06 (16/08) — TOUT compte rattaché soumet personnellement, dirigeant de
                  ville, senior, coordinateur et secrétariat compris. `null` ne signifie plus
                  « ce rôle n'a rien à déclarer » mais seulement « compte sans assemblée de
                  rattachement, ou superAdmin » → aucun badge. */}
              {u.goalSubmitted != null && (
                <Text style={[styles.submittedPill, !u.goalSubmitted && styles.submittedPillPending]}>
                  {u.goalSubmitted ? t('membres.submittedYes') : t('membres.submittedNo')}
                </Text>
              )}
              {!u.active && <Text style={styles.inactivePill}>{t('membres.inactive')}</Text>}
              <Ionicons name="chevron-forward" size={16} color={colors.ink3} />
            </Card>
          );
        })}
        {rows.length === 0 && !!firstPage && <Text style={styles.empty}>{t('membres.empty')}</Text>}
        {!last && (
          <Button
            label={t('membres.loadMore')}
            variant="soft"
            height={46}
            loading={loadingMore}
            disabled={!online}
            onPress={loadMore}
            style={{ marginTop: 12 }}
          />
        )}
        {!last && !online && <Text style={styles.empty}>{t('offline.onlineOnly')}</Text>}
      </View>

      <MemberGoalsModal
        member={openedMember}
        secretariat={me?.superAdmin === true || isSecretariat(me)}
        onClose={() => setOpenedMember(null)}
      />

    </ScreenShell>
  );
}

/**
 * Engagements d'une personne (JP 31/07) — ouverts en cliquant sur son nom dans la liste.
 *
 * <p>Un SEUL volet depuis le 16/08 (RG-BQ-01) : ses engagements personnels. Le volet « engagement
 * de l'assemblée qu'elle dirige » a disparu du contrat — un dirigeant déclare comme tout le monde.
 * Liste vide ⇒ on le DIT explicitement plutôt que d'afficher une carte vide (demande de JP).
 *
 * <p>Deux recours back-office y sont logés, faute d'écran dédié sur mobile : la RELANCE (ouverte à
 * tout dirigeant qui voit la personne) et le DÉVERROUILLAGE (secrétariat / superAdmin), qui rouvre
 * l'année pour que la personne corrige elle-même. ⚠ Éditer l'engagement d'un tiers n'existe pas
 * côté backend : ne pas le câbler.
 */
function MemberGoalsModal({
  member,
  secretariat,
  onClose,
}: {
  member: AdminUserResponse | null;
  secretariat: boolean;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  // D-HL-24 / RG-HL-47 (JP 07/12, cas G8) : relance et déverrouillage restent EN LIGNE — grisés hors ligne, jamais un
  // bouton mort qui finit sur une erreur réseau.
  const { online } = useNetworkStatus();
  const [acting, setActing] = useState(false);
  // D-HL-37 (JP 08/12) : fiche gardée à l'ouverture (index LRU `lead.details-idx`), But lu sous son nom exact
  // (`goals.active`, OFF-4). Hors ligne : fiche déjà ouverte avec « Données du … », sinon « Pas encore enregistré… ».
  const memberId = member?.id ?? null;
  const goalsRes = useLeadResource<MemberGoalsResponse>(
    memberId ? leadMembersGoals(memberId, null) : null,
    ({ timeout }) => fetchMemberGoals(memberId ?? '', undefined, { timeout }),
    { maxAgeMs: LEAD_AGE_SHORT, lru: 'details' },
  );
  const goalRes = useOfflineResource<ActiveGoal>(GOALS_ACTIVE_RESOURCE, ({ timeout }) => getActiveGoal({ timeout }), {
    maxAgeMs: GOALS_ACTIVE_MAX_AGE_MS,
    revalidateOnFocus: false,
    enabled: !!member,
  });
  const data = goalsRes.data;
  const goal = goalRes.data;
  const offlineLine = useLeadOfflineLine(member ? goalsRes : null);
  const loading = goalsRes.loading && online;
  // On garde la NATURE de l'erreur, pas son libellé : la traduction se fait au rendu.
  const errStatus = (goalsRes.error as { response?: { status?: number } } | null)?.response?.status;
  const error: 'forbidden' | 'other' | null =
    errStatus === 403 ? 'forbidden' : goalsRes.error && !data && online ? 'other' : null;

  const catByCode = useMemo(
    () => new Map((goal?.categories ?? []).map((c) => [c.code, c])),
    [goal],
  );

  const line = (p: PledgeResponse) => {
    const cat = catByCode.get(p.categoryCode);
    const value = p.targetAmount != null
      ? `${p.targetAmount.toLocaleString('fr-FR')} ${goal?.defaultCurrency ?? ''}`.trim()
      : `${p.targetCount ?? 0}${cat?.unitLabel ? ` ${cat.unitLabel}` : ''}`;
    return (
      <View key={p.id} style={styles.pledgeRow}>
        <Text style={styles.pledgeLabel} numberOfLines={2}>{goalName(cat, p.categoryCode)}</Text>
        <Text style={styles.pledgeValue}>{value}</Text>
      </View>
    );
  };

  const empty = !!data && data.memberPledges.length === 0;
  const locked = !!data && data.memberPledges.length > 0 && data.memberPledges.every((p) => p.locked);

  /** Relance nominative — anti-spam 24 h côté serveur. */
  const onRemind = async () => {
    if (!member) return;
    setActing(true);
    try {
      await sendMemberReminder(member.id);
      notify(t('goals.members.reminderSentTitle'), t('goals.members.reminderSentBody', { name: member.fullName }));
    } catch (e: any) {
      const code = e?.response?.data?.error;
      notify(
        t('goals.members.reminderRefused'),
        code === 'MEMBER_ALREADY_SUBMITTED'
          ? t('errors.goals.MEMBER_ALREADY_SUBMITTED')
          : code === 'REMINDER_ALREADY_SENT'
            ? t('errors.goals.REMINDER_ALREADY_SENT')
            : e?.response?.data?.message ?? t('errors.tryAgain'),
      );
    } finally {
      setActing(false);
    }
  };

  /** RG-BQ-08 — le seul recours après soumission : rouvrir, la personne corrige elle-même. */
  const onUnlock = async () => {
    if (!member) return;
    const ok = await confirmDialog(
      t('membres.unlockTitle'),
      t('membres.unlockConfirm', { name: member.fullName }),
      t('membres.unlock'),
      true,
    );
    if (!ok) return;
    setActing(true);
    try {
      await unlockMember(member.id, data?.year);
      notify(t('membres.unlockedTitle'), t('membres.unlockedBody', { name: member.fullName }));
      onClose();
    } catch (e: any) {
      notify(t('common.appName'), e?.response?.data?.message ?? t('errors.tryAgain'));
    } finally {
      setActing(false);
    }
  };

  return (
    <Modal visible={!!member} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Card style={styles.modalCard}>
          <Text style={styles.modalTitle}>{t('membres.goalsTitle', { name: member?.fullName ?? '' })}</Text>

          {loading && <ActivityIndicator color={colors.moss} style={{ marginTop: 20 }} />}
          {!!offlineLine && <Text style={styles.savedAt}>{offlineLine}</Text>}
          {!loading && error && (
            <Text style={styles.empty}>
              {error === 'forbidden' ? t('membres.goalsNoAccess') : t('membres.goalsError')}
            </Text>
          )}
          {!loading && !error && empty && <Text style={styles.empty}>{t('membres.goalsEmpty')}</Text>}

          {!loading && !error && !empty && !!data && (
            <View style={{ marginTop: 14, gap: 16 }}>
              <View>
                <Text style={styles.sectionLabel}>{t('membres.goalsPersonal')}</Text>
                {data.memberPledges.map(line)}
              </View>
            </View>
          )}

          {!loading && !error && data && (
            <View style={{ gap: 8, marginTop: 16 }}>
              {!locked && (
                <Button
                  label={t('goals.members.remind')}
                  variant="soft"
                  height={44}
                  loading={acting}
                  disabled={!online}
                  onPress={onRemind}
                  iconLeft={<Ionicons name="notifications-outline" size={17} color={colors.mossDeep} />}
                />
              )}
              {secretariat && locked && (
                <Button
                  label={t('membres.unlock')}
                  variant="ghost"
                  height={44}
                  loading={acting}
                  disabled={!online}
                  onPress={onUnlock}
                  iconLeft={<Ionicons name="lock-open-outline" size={17} color={colors.mossDeep} />}
                />
              )}
              {!online && <Text style={styles.empty}>{t('offline.onlineOnly')}</Text>}
            </View>
          )}

          <Pressable onPress={onClose} style={{ marginTop: 18, alignItems: 'center' }}>
            <Text style={styles.cancelLink}>{t('common.ok')}</Text>
          </Pressable>
        </Card>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  savedAt: { fontFamily: fonts.sans, fontSize: 12, color: colors.clay, marginTop: 6 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 2 },
  title: { fontFamily: fonts.serif, fontSize: 28, color: colors.ink, letterSpacing: -0.4 },
  subtitle: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, marginTop: 4 },
  presetRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', maxWidth: '100%', marginTop: 12,
    backgroundColor: colors.mossTint2, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 99,
  },
  presetText: { flexShrink: 1, fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.mossDeep },
  searchBox: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14,
    borderWidth: 1, borderColor: 'rgba(42,38,32,0.15)', borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 8, backgroundColor: colors.paper,
  },
  searchInput: { flex: 1, fontFamily: fonts.sans, fontSize: 14.5, color: colors.ink, padding: 0 },
  count: { fontFamily: fonts.sans, fontSize: 12, color: colors.ink3, marginTop: 14, marginBottom: 8 },
  itemCard: { paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatar: {
    width: 38, height: 38, borderRadius: 19, backgroundColor: colors.moss,
    alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { color: colors.white, fontFamily: fonts.serif, fontSize: 15 },
  itemName: { fontFamily: fonts.sans, fontSize: 14.5, fontWeight: '600', color: colors.ink },
  itemMeta: { fontFamily: fonts.sans, fontSize: 11.5, color: colors.ink3, marginTop: 2 },
  countRow: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  submittedCounter: {
    fontFamily: fonts.sans, fontSize: 12, fontWeight: '700', color: colors.mossDeep,
    backgroundColor: colors.mossTint, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 99,
  },
  submittedPill: {
    fontFamily: fonts.sans, fontSize: 10.5, fontWeight: '700', color: colors.mossDeep,
    backgroundColor: colors.mossTint, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 99,
  },
  submittedPillPending: { color: colors.earthDeep, backgroundColor: 'rgba(201,149,107,0.22)' },
  inactivePill: {
    fontFamily: fonts.mono, fontSize: 9.5, color: colors.ink3, letterSpacing: 0.6,
    textTransform: 'uppercase', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 99,
    backgroundColor: 'rgba(42,38,32,0.05)', borderWidth: 1, borderColor: 'rgba(42,38,32,0.07)',
    overflow: 'hidden',
  },
  empty: { fontFamily: fonts.serif, fontStyle: 'italic', color: colors.ink3, textAlign: 'center', paddingVertical: 20 },
  backdrop: { flex: 1, backgroundColor: 'rgba(22,41,31,0.45)', justifyContent: 'center', padding: 20 },
  modalCard: { paddingHorizontal: 20, paddingVertical: 20, maxHeight: '80%' },
  modalTitle: { fontFamily: fonts.serif, fontSize: 22, color: colors.ink },
  cancelLink: { fontFamily: fonts.sans, fontSize: 14, color: colors.ink3 },
  sectionLabel: {
    fontFamily: fonts.mono, fontSize: 10, color: colors.ink3, letterSpacing: 0.8,
    textTransform: 'uppercase', marginBottom: 6,
  },
  pledgeRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12,
    paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: 'rgba(42,38,32,0.07)',
  },
  pledgeLabel: { flex: 1, fontFamily: fonts.sans, fontSize: 13.5, color: colors.ink2 },
  pledgeValue: { fontFamily: fonts.sans, fontSize: 13.5, fontWeight: '600', color: colors.ink },
});
