import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import Button from '@/components/Button';
import CheckRow from '@/components/CheckRow';
import DeclarationForm, {
  draftLinesToRequest,
  draftTotal,
  firstDraftError,
  round2,
  type DraftLine,
} from '@/components/DeclarationForm';
import ErrorBanner from '@/components/ErrorBanner';
import Field from '@/components/Field';
import { GiftAidConsent, GiftAidDonorFields } from '@/components/GiftAidFields';
import Label from '@/components/Label';
import ScreenShell from '@/components/ScreenShell';
import SelectField from '@/components/SelectField';
import { colors, fonts } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import { createGuestDeclaration, type PaymentMethod } from '@/services/donationApi';
import {
  donorComplete,
  EMPTY_DONOR,
  getGiftAidStatus,
  giftAidRequest,
  type GiftAidStatus,
  type GuestGiftAidMethod,
} from '@/services/giftAidApi';
import { listMyUnits, type LeaderUnitView } from '@/services/leaderApi';
import { notify } from '@/utils/dialogs';
import { declarationErrorMessage } from '@/utils/donationErrors';
import { toLocalDate } from '@/utils/format';
import { goBack } from '@/utils/navigation';

/**
 * JP 30/12 (contrat 30_12_2026/02 §4, §8.3) — LE DON D'UN INVITÉ, personne sans compte, déjà remis au trésorier. Il
 * compte pour l'assemblée, jamais comme don personnel du trésorier ; le serveur revérifie l'affectation.
 *
 * <p>Réseau obligatoire : ni file hors ligne, ni renvoi automatique (un doublon fausserait les comptes), et rien n'est
 * gardé sur le téléphone (nom, adresse). Une coupure pendant l'envoi demande donc de vérifier la liste d'abord.
 */
export default function GuestGiftScreen() {
  const { t, language } = useLanguage();
  const [units, setUnits] = useState<LeaderUnitView[] | null>(null);
  const [unitsFailed, setUnitsFailed] = useState(false);
  const [unitId, setUnitId] = useState<string | null>(null);
  const [guestName, setGuestName] = useState('');
  const [currency, setCurrency] = useState('GBP');
  const [date, setDate] = useState(new Date());
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | null>(null);
  const [saving, setSaving] = useState(false);

  const [giftAid, setGiftAid] = useState<GiftAidStatus | null>(null);
  const [wantsGiftAid, setWantsGiftAid] = useState(false);
  const [method, setMethod] = useState<GuestGiftAidMethod>('GUEST_ON_DEVICE');
  const [consent, setConsent] = useState(false);
  const [donor, setDonor] = useState(EMPTY_DONOR);

  // Le Gift Aid dépend du pays de l'assemblée CHOISIE : tout accord coché pour une autre est annulé.
  const latestUnit = useRef<string | null>(null);
  const pickUnit = useCallback((id: string) => {
    latestUnit.current = id;
    setUnitId(id);
    setGiftAid(null);
    setWantsGiftAid(false);
    setConsent(false);
    getGiftAidStatus(id)
      .then((s) => latestUnit.current === id && setGiftAid(s))
      .catch(() => undefined);
  }, []);

  const loadUnits = useCallback(async () => {
    try {
      const list = await listMyUnits();
      setUnits(list);
      setUnitsFailed(false);
      if (list.length === 1) pickUnit(list[0].unitId);
    } catch {
      setUnitsFailed(true);
    }
  }, [pickUnit]);

  useEffect(() => {
    void loadUnits();
  }, [loadUnits]);

  const options = useMemo(
    () => (units ?? []).map((u) => ({ id: u.unitId, name: `${u.unitName} · ${u.localityName}` })),
    [units],
  );

  const chooseMethod = (m: GuestGiftAidMethod) => {
    setMethod(m);
    setConsent(false);
  };

  const invalid = (): string | null => {
    if (!unitId) return t('guestGift.pickUnit');
    if (!guestName.trim()) return t('errors.donations.GUEST_NAME_REQUIRED');
    const problem = firstDraftError(lines);
    if (problem === 'INVALID_AMOUNT') return t('declare.invalidAmount');
    if (problem === 'NO_AMOUNT') return t('declare.needsOneLine');
    if (wantsGiftAid && !consent) return t('errors.donations.GIFT_AID_CONSENT_REQUIRED');
    if (wantsGiftAid && !donorComplete(donor)) return t('errors.donations.GIFT_AID_FIELDS_REQUIRED');
    return null;
  };

  const submit = async () => {
    if (saving) return;
    const problem = invalid();
    if (problem || !unitId) {
      notify(t('common.appName'), problem ?? '');
      return;
    }
    setSaving(true);
    try {
      const saved = await createGuestDeclaration({
        unitId,
        guestName: guestName.trim(),
        donationDate: toLocalDate(date),
        currency,
        declaredTotal: round2(draftTotal(lines)),
        lines: draftLinesToRequest(lines),
        ...(paymentMethod ? { paymentMethod } : {}),
        ...(wantsGiftAid && giftAid?.textVersion
          ? { giftAid: { ...giftAidRequest(donor, giftAid, language), method } }
          : {}),
      });
      notify(t('common.appName'), t('guestGift.saved'));
      router.replace(`/(tabs)/leader/declaration/${saved.id}`);
    } catch (e: any) {
      if (e?.response?.data?.error === 'GIFT_AID_TEXT_OUTDATED') {
        setConsent(false);
        await getGiftAidStatus(unitId).then(setGiftAid).catch(() => undefined);
      }
      notify(
        t('common.appName'),
        // Sans réponse du serveur, le don a pu être enregistré quand même.
        e?.response ? declarationErrorMessage(e, t, t('errors.saveFailed')) : t('guestGift.checkList'),
      );
      setSaving(false);
    }
  };

  return (
    <KeyboardAvoidingView behavior="padding" enabled={Platform.OS === 'android'} style={{ flex: 1 }}>
      <ScreenShell automaticallyAdjustKeyboardInsets>
        <Pressable
          onPress={() => goBack()}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t('common.back')}
          style={{ alignSelf: 'flex-start' }}
        >
          <Ionicons name="chevron-back" size={22} color={colors.ink2} />
        </Pressable>
        <Text style={styles.title}>{t('guestGift.title')}</Text>
        <Text style={styles.intro}>{t('guestGift.intro')}</Text>

        {unitsFailed ? (
          <ErrorBanner message={t('treasury.loadError')} onRetry={() => void loadUnits()} />
        ) : !units ? (
          <ActivityIndicator color={colors.moss} style={{ marginTop: 40 }} />
        ) : units.length === 0 ? (
          <Text style={styles.intro}>{t('guestGift.noUnits')}</Text>
        ) : (
          <>
            <SelectField
              label={t('guestGift.unit')}
              options={options}
              pick={options.find((o) => o.id === unitId) ?? null}
              onChange={(o) => pickUnit(o.id)}
            />
            <View style={{ marginTop: 18 }}>
              <Label style={{ marginBottom: 8 }}>{t('guestGift.name')}</Label>
              <Field
                value={guestName}
                onChangeText={setGuestName}
                maxLength={120}
                autoCapitalize="words"
                autoCorrect={false}
                autoComplete="off"
                accessibilityLabel={t('guestGift.name')}
              />
            </View>

            <DeclarationForm
              date={date}
              onDateChange={setDate}
              currency={currency}
              onCurrencyChange={setCurrency}
              lines={lines}
              onLinesChange={setLines}
              paymentMethod={paymentMethod}
              onPaymentMethodChange={setPaymentMethod}
              paymentHint={t('guestGift.paymentHint')}
              notePlaceholder={t('guestGift.note')}
            />

            {giftAid?.active && giftAid.texts && (
              <View style={{ marginTop: 22, gap: 14 }}>
                <CheckRow
                  checked={wantsGiftAid}
                  onToggle={() => {
                    setWantsGiftAid((v) => !v);
                    setConsent(false);
                  }}
                  accessibilityLabel={t('guestGift.giftAid')}
                >
                  <Text style={styles.choice}>{t('guestGift.giftAid')}</Text>
                </CheckRow>

                {wantsGiftAid && (
                  <>
                    <View accessibilityRole="radiogroup" style={{ gap: 10 }}>
                      {([
                        ['GUEST_ON_DEVICE', 'guestGift.methodDevice'],
                        ['PAPER_FORM', 'guestGift.methodPaper'],
                      ] as const).map(([m, key]) => (
                        <Pressable
                          key={m}
                          onPress={() => chooseMethod(m)}
                          accessibilityRole="radio"
                          aria-checked={method === m}
                          style={styles.method}
                        >
                          <Ionicons
                            name={method === m ? 'radio-button-on' : 'radio-button-off'}
                            size={20}
                            color={colors.moss}
                          />
                          <Text style={styles.choice}>{t(key)}</Text>
                        </Pressable>
                      ))}
                    </View>

                    {method === 'GUEST_ON_DEVICE' ? (
                      <GiftAidConsent
                        text={giftAid.texts.single}
                        checked={consent}
                        onToggle={() => setConsent((v) => !v)}
                      />
                    ) : (
                      <>
                        <Text style={styles.hint}>{t('guestGift.paperKeep')}</Text>
                        <CheckRow
                          checked={consent}
                          onToggle={() => setConsent((v) => !v)}
                          accessibilityLabel={t('guestGift.paperConfirm')}
                        >
                          <Text style={styles.choice}>{t('guestGift.paperConfirm')}</Text>
                        </CheckRow>
                      </>
                    )}
                    <GiftAidDonorFields donor={donor} onChange={setDonor} guest />
                  </>
                )}
              </View>
            )}

            <Button
              label={t('guestGift.submit')}
              onPress={() => void submit()}
              loading={saving}
              fullWidth
              height={58}
              style={{ marginTop: 22 }}
            />
          </>
        )}
      </ScreenShell>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: fonts.serif, fontSize: 28, color: colors.ink, letterSpacing: -0.4, marginTop: 14 },
  intro: { fontFamily: fonts.sans, fontSize: 13, lineHeight: 20, color: colors.ink3, marginTop: 6 },
  choice: { flex: 1, fontFamily: fonts.sans, fontSize: 14, lineHeight: 20, color: colors.ink },
  method: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  hint: { fontFamily: fonts.sans, fontSize: 12.5, lineHeight: 18, color: colors.ink2 },
});
