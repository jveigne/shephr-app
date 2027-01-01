import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, KeyboardAvoidingView, Platform } from 'react-native';
import { router } from 'expo-router';
import { goBack } from '@/utils/navigation';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Label from '@/components/Label';
import Button from '@/components/Button';
import GiftAidModal from '@/components/GiftAidModal';
import HandDivider from '@/components/HandDivider';
import DeclarationForm, {
  draftLinesToRequest,
  draftTotal,
  firstDraftError,
  round2,
  type DraftLine,
} from '@/components/DeclarationForm';
import { colors, fonts } from '@/theme';
import { useDonationCategories } from '@/hooks/useDonationCategories';
import { useGiftAid } from '@/hooks/useGiftAid';
import { useAuth } from '@/contexts/AuthContext';
import { createDeclaration, type DeclarationResponse, type PaymentMethod } from '@/services/donationApi';
import { mayPromptGiftAid, rememberGiftAidRefusal } from '@/services/giftAidApi';
import { fmtAmount, fmtDateLong, parseLocalDate, toLocalDate } from '@/utils/format';
import { notify } from '@/utils/dialogs';
import { declarationErrorMessage } from '@/utils/donationErrors';
import { useLanguage } from '@/contexts/LanguageContext';

/**
 * Lot T7 (décision J-1, JP 14/09) — DÉCLARER UN VERSEMENT, PAS UN DON ISOLÉ.
 *
 * <p>L'écran saisissait un montant, une rubrique, une date. Il saisit désormais l'acte réel :
 * une date, une devise, et N lignes « rubrique + montant » dont le total se calcule en direct.
 * Sans ce regroupement, le trésorier voit deux lignes de 200 et 100 là où il a constaté UN
 * versement de 300, et ne peut pas les rapprocher (§9 de docs/donations-etat-des-lieux.md).
 *
 * <p>Rien de bancaire, aucune référence, aucun encaissement : le module est 100 % déclaratif. Mode de paiement, sujets
 * de prière et Gift Aid (JP 30/12, contrat 30_12_2026/02 §8.1) sont facultatifs et ne bloquent jamais l'envoi. La
 * « référence CMCI-xxxx » fabriquée côté client a disparu au lot T1 (défaut G) — ne pas la réintroduire.
 */
/**
 * Fermeture de la modale de déclaration — la garde contre la croix morte vit dans
 * `utils/navigation.goBack`.
 *
 * Au niveau module, et pas dans `DeclareScreen` : `SuccessScreen` est un composant séparé qui
 * ferme lui aussi (bouton « Terminer »).
 */
const dismiss = () => goBack();

export default function DeclareScreen() {
  const insets = useSafeAreaInsets();
  const { t, language } = useLanguage();
  const { me } = useAuth();

  const [currency, setCurrency] = useState('GBP');
  // Défaut F (14/09) : la date était figée — on ne pouvait déclarer qu'aujourd'hui. Elle est
  // saisissable, dans le PASSÉ uniquement (`@PastOrPresent` côté serveur).
  const [date, setDate] = useState(new Date());
  // Vide au départ : depuis le 15/09 la ventilation est une GRILLE FIXE, `DeclarationForm` la
  // remplit avec une ligne par rubrique dès que le référentiel arrive (`syncLinesToCategories`).
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | null>(null);
  const [prayerTopics, setPrayerTopics] = useState('');
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState<DeclarationResponse | null>(null);

  const { status: giftAid, reload: reloadGiftAid } = useGiftAid();
  const [giftAidOpen, setGiftAidOpen] = useState(false);
  const [giftAidRefused, setGiftAidRefused] = useState(false);
  const userId = me?.id ?? null;
  const proposable = !!giftAid?.active && !giftAid.declaration;
  // RG-RHO-32 : la fenêtre s'ouvre seule à l'arrivée, une seule fois, et pas dans les 30 jours d'un « Pas maintenant ».
  // Le PREMIER statut reçu décide, proposable ou non : sinon un retrait fait ici la rouvrirait aussitôt.
  const prompted = useRef(false);
  useEffect(() => {
    if (!giftAid || !userId || prompted.current) return;
    prompted.current = true;
    if (!proposable) return;
    void mayPromptGiftAid(userId).then((may) => may && setGiftAidOpen(true));
  }, [giftAid, proposable, userId]);

  const refuseGiftAid = () => {
    setGiftAidOpen(false);
    setGiftAidRefused(true);
    if (userId) void rememberGiftAidRefusal(userId);
  };

  const onSubmit = async () => {
    const problem = firstDraftError(lines);
    if (problem === 'INVALID_AMOUNT') {
      notify(t('common.appName'), t('declare.invalidAmount'));
      return;
    }
    // Plus de 'NO_CATEGORY' : chaque ligne EST une rubrique du référentiel (grille fixe, 15/09).
    if (problem === 'NO_AMOUNT') {
      notify(t('common.appName'), t('declare.needsOneLine'));
      return;
    }
    setLoading(true);
    try {
      // Le total est CALCULÉ, jamais saisi : le serveur exige `declaredTotal = Σ des lignes`
      // (422 DECLARED_TOTAL_MISMATCH), l'envoyer calculé rend l'écart impossible côté mobile.
      const declaration = await createDeclaration({
        donationDate: toLocalDate(date),
        currency,
        declaredTotal: round2(draftTotal(lines)),
        lines: draftLinesToRequest(lines),
        ...(paymentMethod ? { paymentMethod } : {}),
        ...(prayerTopics.trim() ? { prayerTopics: prayerTopics.trim() } : {}),
      });
      setDone(declaration);
    } catch (e: any) {
      notify(t('common.appName'), declarationErrorMessage(e, t, t('errors.saveFailed')));
    } finally {
      setLoading(false);
    }
  };

  if (done) return <SuccessScreen declaration={done} />;

  return (
    <KeyboardAvoidingView
      // iOS : la liste s'ajuste seule et amène le champ touché au-dessus du clavier ; Android : l'écran rétrécit.
      behavior="padding"
      enabled={Platform.OS === 'android'}
      style={{ flex: 1 }}
    >
      <ScreenShell withTabBar={false} paddingTop={insets.top ? 4 : 16} automaticallyAdjustKeyboardInsets>
        <View style={styles.headerRow}>
          <Pressable onPress={dismiss} hitSlop={10}>
            <Ionicons name="close" size={26} color={colors.ink2} />
          </Pressable>
        </View>
        <Text style={styles.title}>{t('declare.title')}</Text>
        <View style={styles.scripture}>
          <Text style={styles.scriptureText}>{t('declare.scripture')}</Text>
          <Text style={styles.scriptureRef}>{t('declare.scriptureRef')}</Text>
        </View>
        <Text style={styles.intro}>{t('declare.intro')}</Text>

        <DeclarationForm
          date={date}
          onDateChange={setDate}
          currency={currency}
          onCurrencyChange={setCurrency}
          lines={lines}
          onLinesChange={setLines}
          paymentMethod={paymentMethod}
          onPaymentMethodChange={setPaymentMethod}
          prayerTopics={prayerTopics}
          onPrayerTopicsChange={setPrayerTopics}
        />

        {giftAid?.active && (
          <View style={{ marginTop: 22 }}>
            <Card onPress={() => setGiftAidOpen(true)} style={styles.giftAid}>
              <Ionicons
                name={giftAid.declaration ? 'checkmark-circle' : 'add-circle-outline'}
                size={20}
                color={colors.moss}
              />
              <Text style={styles.giftAidText}>
                {giftAid.declaration
                  ? t('giftAid.activeSince', { date: fmtDateLong(new Date(giftAid.declaration.acceptedAt), language) })
                  : t('giftAid.add')}
              </Text>
              <Ionicons name="chevron-forward" size={16} color={colors.ink3} />
            </Card>
            {giftAidRefused && !giftAid.declaration && (
              <Text style={styles.giftAidHint}>{t('giftAid.refusedHint')}</Text>
            )}
          </View>
        )}

        <Button
          label={t('declare.submit')}
          onPress={onSubmit}
          loading={loading}
          fullWidth
          height={58}
          style={{ marginTop: 22 }}
          iconLeft={<Ionicons name="checkmark" size={20} color={colors.white} />}
        />

        <Text style={styles.footnote}>{t('declare.footnote')}</Text>
      </ScreenShell>
      {giftAidOpen && giftAid && (
        <GiftAidModal
          status={giftAid}
          onRefuse={refuseGiftAid}
          onClose={() => setGiftAidOpen(false)}
          onChanged={reloadGiftAid}
        />
      )}
    </KeyboardAvoidingView>
  );
}

function SuccessScreen({ declaration }: { declaration: DeclarationResponse }) {
  const { t, language } = useLanguage();
  const { labelOf, metaOf } = useDonationCategories();

  return (
    <ScreenShell withTabBar={false} paddingTop={40}>
      <View style={{ alignItems: 'center' }}>
        <View style={styles.checkBubble}>
          <Ionicons name="checkmark" size={38} color={colors.white} />
        </View>
        <Text style={styles.successTitle}>{t('declare.successTitle')}</Text>
        <Text style={styles.successHint}>{t('declare.successHint')}</Text>
      </View>

      <Card variant="paper2" style={styles.receipt}>
        <View style={styles.receiptHeader}>
          <Text style={styles.receiptMono}>{t('declare.receipt')}</Text>
        </View>
        <HandDivider style={{ marginVertical: 12 }} />
        <View style={styles.rec1}>
          <Text style={styles.recLabel}>{t('declare.totalDeclared')}</Text>
          <Text style={styles.recAmount}>
            {fmtAmount(declaration.declaredTotal, declaration.currency)}
          </Text>
        </View>
        <View style={styles.recRow}>
          <Text style={styles.recLabel}>{t('detail.date')}</Text>
          <Text style={styles.recValue}>
            {fmtDateLong(parseLocalDate(declaration.donationDate), language)}
          </Text>
        </View>

        <HandDivider style={{ marginVertical: 14 }} />
        <Label style={{ marginBottom: 8 }}>{t('declare.breakdown')}</Label>
        {declaration.lines.map((line) => {
          const meta = metaOf(line.category);
          return (
            <View key={line.id} style={styles.recRow}>
              <View style={styles.recLineLabel}>
                <Ionicons name={meta.icon} size={14} color={meta.tone} />
                <Text style={[styles.recValue, { color: meta.tone, fontWeight: '700' }]}>
                  {labelOf(line.category)}
                </Text>
              </View>
              <Text style={styles.recValue}>
                {fmtAmount(line.amount, declaration.currency)}
              </Text>
            </View>
          );
        })}

        <HandDivider style={{ marginVertical: 14 }} />
        <Text style={styles.verse}>{t('declare.verseQuote')}</Text>
      </Card>

      <View style={{ flexDirection: 'row', gap: 10, marginTop: 22 }}>
        <Button
          label={t('declare.viewDonations')}
          variant="ghost"
          onPress={() => router.replace('/(tabs)/donations')}
          style={{ flex: 1 }}
        />
        <Button label={t('declare.finish')} onPress={dismiss} style={{ flex: 1 }} />
      </View>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', justifyContent: 'flex-end', marginBottom: 6 },
  title: {
    fontFamily: fonts.serif,
    fontSize: 30,
    color: colors.ink,
    letterSpacing: -0.5,
    marginTop: 2,
  },
  intro: {
    fontFamily: fonts.sans,
    fontSize: 13,
    color: colors.ink3,
    marginTop: 6,
    lineHeight: 20,
    maxWidth: 320,
  },
  scripture: {
    marginTop: 14,
    paddingLeft: 14,
    borderLeftWidth: 2,
    borderLeftColor: colors.earth,
  },
  scriptureText: {
    fontFamily: fonts.serif,
    fontSize: 14,
    lineHeight: 21,
    fontStyle: 'italic',
    color: colors.mossSoft,
  },
  scriptureRef: { fontFamily: fonts.sans, fontSize: 12, color: colors.ink3, marginTop: 6 },
  giftAid: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  giftAidText: { flex: 1, fontFamily: fonts.sans, fontSize: 14.5, fontWeight: '600', color: colors.ink },
  giftAidHint: { fontFamily: fonts.sans, fontSize: 12.5, lineHeight: 18, color: colors.ink3, marginTop: 8 },
  footnote: {
    textAlign: 'center',
    marginTop: 14,
    fontSize: 12,
    color: colors.ink3,
    fontFamily: fonts.sans,
    lineHeight: 18,
    paddingHorizontal: 24,
  },
  checkBubble: {
    width: 78,
    height: 78,
    borderRadius: 39,
    backgroundColor: colors.moss,
    alignItems: 'center',
    justifyContent: 'center',
  },
  successTitle: {
    fontFamily: fonts.serif,
    fontSize: 26,
    color: colors.ink,
    marginTop: 18,
    textAlign: 'center',
  },
  successHint: {
    fontFamily: fonts.sans,
    fontSize: 13,
    color: colors.ink3,
    marginTop: 6,
    textAlign: 'center',
    maxWidth: 280,
  },
  receipt: {
    marginTop: 24,
    paddingHorizontal: 22,
    paddingVertical: 24,
    borderStyle: 'dashed',
    borderColor: 'rgba(42,38,32,0.22)',
  },
  receiptHeader: { flexDirection: 'row', justifyContent: 'space-between' },
  receiptMono: {
    fontFamily: fonts.mono,
    fontSize: 10.5,
    color: colors.ink3,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  rec1: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  recAmount: { fontFamily: fonts.serif, fontSize: 28, color: colors.ink },
  recRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 10,
    gap: 12,
  },
  recLineLabel: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 },
  recLabel: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3 },
  recValue: { fontFamily: fonts.sans, fontSize: 13.5, color: colors.ink, textAlign: 'right' },
  verse: {
    fontFamily: fonts.serif,
    fontSize: 13,
    fontStyle: 'italic',
    color: colors.mossSoft,
    textAlign: 'center',
  },
});
