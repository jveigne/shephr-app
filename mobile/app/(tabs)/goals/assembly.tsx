import React, { useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ActivityIndicator,
  Linking,
} from 'react-native';

import { goBack } from '@/utils/navigation';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Label from '@/components/Label';
import Button from '@/components/Button';
import { colors, fonts } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { confirmDialog, notify } from '@/utils/dialogs';
import { changeMyAssembly } from '@/services/unitApi';
import { listUnits, type UnitResponse } from '@/services/adminApi';
import {
  listCountries, listLocalities, listZones,
  type CountrySummary, type LocalitySummary, type ZoneSummary,
} from '@/services/orgApi';
import { contactMailto, useContactSettings } from '@/services/contactApi';
import SelectField from '@/components/SelectField';
import { useNetworkStatus } from '@/services/offline/network';
import {
  LEAD_AGE_LONG,
  LEAD_ORG_COUNTRIES,
  LEAD_ORG_LOCALITIES,
  LEAD_ORG_UNITS,
  LEAD_ORG_ZONES,
  useLeadOfflineLine,
  useLeadResource,
} from '@/services/offline/leadCache';
import { countryOptions } from '@/utils/countries';

/** Région « fictive » pour les villes sans région — voir le `NO_ZONE` de `app/structure.tsx`. */
const NO_ZONE = '__no_zone__';

/**
 * RG-BQ-13 (JP 16/08) — « Changer d'assemblée », en libre-service.
 *
 * <p>Personne ne valide : on choisit sa ville, puis son assemblée, et c'est fait. Les engagements
 * SUIVENT la personne — année courante comme années passées : le total de l'ancienne assemblée
 * baisse, celui de la nouvelle monte. C'est voulu, et c'est dit avant de confirmer.
 *
 * <p>Seule frontière : le ministère (422 `ASSEMBLY_MINISTRY_MISMATCH`). Déplacer QUELQU'UN D'AUTRE
 * reste un acte d'administration (RG-BQ-09, back-office / secrétariat) — pas ici.
 *
 * <p>D-HL-37 (JP 08/12, lot OFF-6) : les listes de choix se lisent d'abord sur le téléphone (`lead.org.*`) ; changer
 * d'assemblée reste EN LIGNE (grisé sans réseau, RG-HL-47).
 */
export default function ChangeAssemblyScreen() {
  const insets = useSafeAreaInsets();
  const { me, refreshMe } = useAuth();
  const { t, language } = useLanguage();
  const contact = useContactSettings();
  const { online } = useNetworkStatus();
  const countriesRes = useLeadResource<CountrySummary[]>(
    LEAD_ORG_COUNTRIES,
    ({ timeout }) => listCountries({ timeout }),
    { maxAgeMs: LEAD_AGE_LONG, revalidateOnFocus: false },
  );
  const zonesRes = useLeadResource<ZoneSummary[]>(
    LEAD_ORG_ZONES,
    ({ timeout }) => listZones({ timeout }),
    { maxAgeMs: LEAD_AGE_LONG, revalidateOnFocus: false },
  );
  const citiesRes = useLeadResource<LocalitySummary[]>(
    LEAD_ORG_LOCALITIES,
    ({ timeout }) => listLocalities({ timeout }),
    { maxAgeMs: LEAD_AGE_LONG, revalidateOnFocus: false },
  );
  const unitsRes = useLeadResource<UnitResponse[]>(
    LEAD_ORG_UNITS,
    ({ timeout }) => listUnits({}, { timeout }),
    { maxAgeMs: LEAD_AGE_LONG, revalidateOnFocus: false },
  );
  const countries = useMemo(() => countriesRes.data ?? [], [countriesRes.data]);
  const zones = useMemo(() => zonesRes.data ?? [], [zonesRes.data]);
  const cities = useMemo(() => citiesRes.data ?? [], [citiesRes.data]);
  const units = useMemo(() => unitsRes.data ?? [], [unitsRes.data]);
  const loading = online && (countriesRes.loading || zonesRes.loading || citiesRes.loading || unitsRes.loading);
  const offlineLine = useLeadOfflineLine(unitsRes);
  // Cascade Nation → Région → Ville (JP 16/08) : la liste à plat des villes du ministère devenait
  // illisible (des centaines d'entrées, homonymes d'une nation à l'autre). Seule la VILLE ouvre
  // la liste des assemblées ; nation et région ne servent qu'à la trouver.
  // D-HL-37 (JP 08/12) : tant que la personne n'a rien choisi, la sélection est DÉRIVÉE des listes (gardées ou reçues).
  const [picked, setPicked] = useState<{ countryId: string; zoneId: string; cityId: string | null } | null>(null);
  const defaults = useMemo(() => {
    // On ouvre la cascade SUR L'ASSEMBLÉE ACTUELLE : le cas courant est de rejoindre une
    // autre assemblée de la même ville. À défaut, on présélectionne les niveaux à choix
    // unique (ministère mono-nation).
    const current = units.find((a) => a.id === me?.goalUnitId);
    const city = current ? cities.find((v) => v.id === current.localityId) : undefined;
    const zone = city?.zoneId ? zones.find((r) => r.id === city.zoneId) : undefined;
    const nationId = zone?.countryId ?? (countries.length === 1 ? countries[0].id : '');
    let defaultZone = zone?.id ?? (city && !city.zoneId ? NO_ZONE : '');
    if (!city && nationId && !zone) {
      const zs = zones.filter((r) => r.countryId === nationId);
      if (zs.length === 1) defaultZone = zs[0].id;
    }
    return { countryId: nationId, zoneId: defaultZone, cityId: city ? city.id : null };
  }, [units, cities, zones, countries, me?.goalUnitId]);
  const selection = picked ?? defaults;
  const { countryId, zoneId, cityId } = selection;
  const setCityId = (id: string | null) => setPicked((p) => ({ ...(p ?? defaults), cityId: id }));
  const [saving, setSaving] = useState(false);

  const zoneOptions = useMemo(() => {
    const list = zones.filter((z) => z.countryId === countryId);
    // Échappatoire pour les villes sans région, sinon injoignables depuis la cascade.
    return cities.some((c) => !c.zoneId)
      ? [...list, { id: NO_ZONE, countryId, countryName: '', name: t('structure.noZone') }]
      : list;
  }, [zones, cities, countryId, t]);

  const cityOptions = useMemo(
    () => cities.filter((c) => (zoneId === NO_ZONE ? !c.zoneId : c.zoneId === zoneId)),
    [cities, zoneId],
  );

  const cityUnits = useMemo(
    () => (cityId ? units.filter((u) => u.localityId === cityId) : []),
    [units, cityId],
  );

  const pickCountry = (id: string) => {
    // Changer de nation invalide la région ET la ville déjà choisies.
    const zs = zones.filter((z) => z.countryId === id);
    setPicked({ countryId: id, zoneId: zs.length === 1 ? zs[0].id : '', cityId: null });
  };

  const onPick = async (unit: UnitResponse) => {
    if (unit.id === me?.goalUnitId) {
      notify(t('assembly.title'), t('assembly.alreadyThere'));
      return;
    }
    const ok = await confirmDialog(
      t('assembly.confirmTitle', { name: unit.name }),
      t('assembly.confirmBody'),
      t('assembly.confirmCta'),
      true,
    );
    if (!ok) return;
    setSaving(true);
    try {
      await changeMyAssembly(unit.id);
      // `goalUnitId` ET `donationUnitId` changent côté serveur : on resynchronise le profil.
      await refreshMe();
      notify(t('assembly.doneTitle'), t('assembly.doneBody', { name: unit.name }));
      goBack();
    } catch (e: any) {
      const status = e?.response?.status;
      const code = e?.response?.data?.error;
      notify(
        t('assembly.refusedTitle'),
        code === 'ASSEMBLY_MINISTRY_MISMATCH'
          ? t('errors.goals.ASSEMBLY_MINISTRY_MISMATCH')
          : status === 404
            ? t('assembly.notFound')
            : e?.response?.data?.message ?? t('errors.tryAgain'),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScreenShell withTabBar={false} paddingTop={insets.top ? 4 : 16}>
      <View style={styles.headerRow}>
        <Pressable onPress={() => goBack()} hitSlop={10}>
          <Ionicons name="arrow-back" size={24} color={colors.ink2} />
        </Pressable>
        <Text style={styles.title}>{t('assembly.title')}</Text>
      </View>
      <Text style={styles.subtitle}>{t('assembly.subtitle')}</Text>
      {!!offlineLine && <Text style={styles.savedAt}>{offlineLine}</Text>}

      {me?.unitNames?.length ? (
        <Card variant="paper2" style={styles.currentCard}>
          <Ionicons name="home-outline" size={18} color={colors.mossSoft} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Label>{t('assembly.current')}</Label>
            <Text style={styles.currentName}>{me.unitNames[0]}</Text>
          </View>
        </Card>
      ) : null}

      <Card variant="tinted" style={styles.warnCard}>
        <Ionicons name="information-circle-outline" size={18} color={colors.moss} />
        <Text style={styles.warnText}>{t('assembly.pledgesFollow')}</Text>
      </Card>

      {loading ? (
        <ActivityIndicator color={colors.moss} style={{ marginTop: 40 }} />
      ) : (
        <>
          {/* Où chercher : nation → région → ville. Chaque niveau ouvre une liste cherchable
              (SelectField) et reste désactivé tant que celui du dessus n'est pas choisi —
              même cascade que l'écran « Rejoindre une assemblée ». */}
          <View style={{ marginTop: 16 }}>
            <SelectField
              label={t('join.pickNation')}
              options={countryOptions(countries, language)}
              pick={countries.find((c) => c.id === countryId) ?? null}
              onChange={(c) => pickCountry(c.id)}
            />
            <SelectField
              label={t('join.pickRegion')}
              options={zoneOptions}
              pick={zoneOptions.find((z) => z.id === zoneId) ?? null}
              onChange={(z) => setPicked({ ...selection, zoneId: z.id, cityId: null })}
              disabled={countryId === ''}
            />
            <SelectField
              label={t('join.pickCity')}
              options={cityOptions}
              pick={cityOptions.find((c) => c.id === cityId) ?? null}
              onChange={(c) => setCityId(c.id)}
              disabled={zoneId === ''}
            />
            {zoneId !== '' && cityOptions.length === 0 && (
              <Text style={styles.empty}>{t('assembly.noCity')}</Text>
            )}
          </View>

          {cityId != null && (
            <>
              <Label style={{ marginTop: 22, marginBottom: 8 }}>{t('assembly.pickAssembly')}</Label>
              <View style={{ gap: 8 }}>
                {cityUnits.map((u) => (
                  <Card
                    key={u.id}
                    variant="paper2"
                    style={styles.row}
                    onPress={saving || !online ? undefined : () => onPick(u)}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.rowName}>{u.name}</Text>
                      {u.id === me?.goalUnitId && (
                        <Text style={styles.rowMeta}>{t('assembly.currentTag')}</Text>
                      )}
                    </View>
                    <Ionicons name="chevron-forward" size={16} color={colors.ink3} />
                  </Card>
                ))}
                {cityUnits.length === 0 && <Text style={styles.empty}>{t('assembly.noAssembly')}</Text>}
              </View>
              {!online && cityUnits.length > 0 && <Text style={styles.savedAt}>{t('offline.onlineOnly')}</Text>}
              {saving && <ActivityIndicator color={colors.moss} style={{ marginTop: 18 }} />}
            </>
          )}

          {/* La VILLE reste créée par le secrétariat (RG-BQ-12) : sans issue de secours, une
              personne dont la ville n'existe pas serait bloquée. */}
          <View style={styles.contactBlock}>
            <Text style={styles.contactHint}>{t('assembly.missingCityHint')}</Text>
            <View style={{ gap: 8, marginTop: 10 }}>
              <Button
                label={t('join.contactWhatsapp')}
                variant="soft"
                onPress={() => Linking.openURL(contact.whatsappUrl).catch(() => {})}
                iconLeft={<Ionicons name="logo-whatsapp" size={18} color={colors.mossDeep} />}
              />
              <Button
                label={t('join.contactMail')}
                variant="ghost"
                onPress={() =>
                  Linking.openURL(contactMailto(t('assembly.contactMailSubject'))).catch(() => {})
                }
                iconLeft={<Ionicons name="mail-outline" size={18} color={colors.mossDeep} />}
              />
            </View>
          </View>
        </>
      )}
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  savedAt: { fontFamily: fonts.sans, fontSize: 12, color: colors.clay, marginTop: 6 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 2 },
  title: { flex: 1, fontFamily: fonts.serif, fontSize: 26, color: colors.ink, letterSpacing: -0.4 },
  subtitle: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, marginTop: 4, lineHeight: 18 },
  currentCard: {
    marginTop: 16, paddingHorizontal: 16, paddingVertical: 13,
    flexDirection: 'row', alignItems: 'center', gap: 10,
  },
  currentName: { fontFamily: fonts.sans, fontSize: 14.5, fontWeight: '600', color: colors.ink, marginTop: 2 },
  warnCard: {
    marginTop: 12, paddingHorizontal: 16, paddingVertical: 13,
    flexDirection: 'row', alignItems: 'center', gap: 10,
  },
  warnText: { flex: 1, fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink2, lineHeight: 18 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 16, paddingVertical: 13,
  },
  rowName: { flex: 1, fontFamily: fonts.sans, fontSize: 14.5, fontWeight: '600', color: colors.ink },
  rowMeta: { fontFamily: fonts.sans, fontSize: 11.5, color: colors.mossSoft, marginTop: 2 },
  empty: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3, fontStyle: 'italic', marginTop: 12 },
  contactBlock: { marginTop: 26, paddingTop: 16, borderTopWidth: 1, borderTopColor: colors.hair },
  contactHint: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, lineHeight: 18 },
});
