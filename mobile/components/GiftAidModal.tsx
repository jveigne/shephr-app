import React, { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Button from '@/components/Button';
import { GiftAidConsent, GiftAidDonorFields } from '@/components/GiftAidFields';
import { colors, fonts } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import {
  acceptGiftAid,
  donorComplete,
  EMPTY_DONOR,
  giftAidRequest,
  withdrawGiftAid,
  type GiftAidStatus,
} from '@/services/giftAidApi';
import { confirmDialog, notify } from '@/utils/dialogs';
import { declarationErrorMessage } from '@/utils/donationErrors';
import { fmtDateLong } from '@/utils/format';

/**
 * JP 30/12 (contrat 30_12_2026/02 §8.2, RG-RHO-32) — FENÊTRE GIFT AID. Une proposition, jamais un passage obligé :
 * « Pas maintenant » est toujours à l'écran, même clavier ouvert, et le don s'enregistre sans elle. La case est décochée
 * à chaque ouverture, mise à jour comprise ; les champs ne sont préremplis que depuis l'accord en cours.
 *
 * À monter seulement quand elle est ouverte : son état (case, saisie) naît et meurt avec elle.
 */
export default function GiftAidModal({
  status,
  onRefuse,
  onClose,
  onChanged,
}: {
  status: GiftAidStatus;
  /** « Pas maintenant » sur une première proposition. */
  onRefuse: () => void;
  onClose: () => void;
  /** Relit l'accord : après un accord, un retrait, ou un texte périmé. */
  onChanged: () => Promise<unknown>;
}) {
  const { t, language } = useLanguage();
  const insets = useSafeAreaInsets();
  const accord = status.declaration;
  const [editing, setEditing] = useState(!accord);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [donor, setDonor] = useState(() =>
    accord
      ? {
          title: accord.title ?? '',
          firstName: accord.firstName,
          lastName: accord.lastName,
          addressLine1: accord.addressLine1,
          postcode: accord.postcode,
        }
      : EMPTY_DONOR,
  );

  const leave = () => {
    if (busy) return;
    if (accord) onClose();
    else onRefuse();
  };

  const submit = async () => {
    if (busy || !checked || !status.textVersion) return;
    if (!donorComplete(donor)) {
      setError(t('errors.donations.GIFT_AID_FIELDS_REQUIRED'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await acceptGiftAid(giftAidRequest(donor, status, language));
      await onChanged();
      onClose();
      notify(t('common.appName'), t('giftAid.saved'));
    } catch (e: any) {
      // Texte périmé : le nouveau est chargé, et la personne doit cocher à nouveau.
      if (e?.response?.data?.error === 'GIFT_AID_TEXT_OUTDATED') {
        setChecked(false);
        await onChanged();
      }
      setError(declarationErrorMessage(e, t, t('errors.saveFailed')));
      setBusy(false);
    }
  };

  const withdraw = async () => {
    const ok = await confirmDialog(
      t('giftAid.withdraw'),
      t('giftAid.withdrawBody'),
      t('giftAid.withdrawConfirm'),
      true,
      t('giftAid.withdrawKeep'),
    );
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await withdrawGiftAid();
      await onChanged();
      onClose();
      notify(t('common.appName'), t('giftAid.withdrawn'));
    } catch (e: any) {
      setError(declarationErrorMessage(e, t, t('errors.updateFailed')));
      setBusy(false);
    }
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={leave}>
      {/* iOS : la liste s'ajuste seule au clavier et amène le champ touché au-dessus ; Android : la feuille rétrécit. */}
      <KeyboardAvoidingView behavior="padding" enabled={Platform.OS === 'android'} style={styles.backdrop}>
        <View
          style={[styles.sheet, { marginTop: insets.top + 12 }]}
          accessibilityViewIsModal
        >
          <View style={styles.header}>
            <Text style={styles.title} accessibilityRole="header">{t('giftAid.title')}</Text>
            <Pressable onPress={leave} hitSlop={12} accessibilityRole="button" disabled={busy}>
              <Text style={styles.close}>{t(accord ? 'giftAid.close' : 'giftAid.notNow')}</Text>
            </Pressable>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            contentContainerStyle={{ gap: 16, paddingBottom: 24 + insets.bottom }}
          >
            {editing && status.active && status.texts ? (
              <>
                <GiftAidConsent
                  text={status.texts.enduring}
                  checked={checked}
                  onToggle={() => setChecked((v) => !v)}
                />
                <GiftAidDonorFields donor={donor} onChange={setDonor} />
                <Text style={styles.hint}>{t('giftAid.privacy')}</Text>
                {!!error && <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text>}
                <Button
                  label={t('giftAid.confirm')}
                  onPress={() => void submit()}
                  loading={busy}
                  disabled={!checked || busy}
                  fullWidth
                />
                <Button
                  label={t(accord ? 'common.cancel' : 'giftAid.notNow')}
                  variant="ghost"
                  onPress={leave}
                  disabled={busy}
                  fullWidth
                />
              </>
            ) : accord ? (
              <>
                <View style={{ gap: 4 }}>
                  <Text style={styles.active}>
                    {t('giftAid.activeSince', { date: fmtDateLong(new Date(accord.acceptedAt), language) })}
                  </Text>
                  <Text style={styles.line}>{t('giftAid.charity', { name: accord.charityName })}</Text>
                  <Text style={styles.line}>
                    {[accord.title, accord.firstName, accord.lastName].filter(Boolean).join(' ')}
                  </Text>
                  <Text style={styles.line}>{accord.addressLine1}</Text>
                  <Text style={styles.line}>{accord.postcode}</Text>
                </View>
                <Text style={styles.hint}>{t('giftAid.privacy')}</Text>
                {!!error && <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text>}
                {status.active && (
                  <Button label={t('giftAid.update')} onPress={() => setEditing(true)} disabled={busy} fullWidth />
                )}
                <Button
                  label={t('giftAid.withdraw')}
                  variant="danger"
                  onPress={() => void withdraw()}
                  loading={busy}
                  fullWidth
                />
              </>
            ) : null}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(20,18,14,0.55)', justifyContent: 'flex-end' },
  sheet: {
    flexShrink: 1,
    backgroundColor: colors.parchment,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 20,
    paddingTop: 18,
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 14 },
  title: { flex: 1, fontFamily: fonts.serif, fontSize: 22, color: colors.ink, letterSpacing: -0.3 },
  close: { fontFamily: fonts.sans, fontSize: 14, fontWeight: '600', color: colors.moss },
  active: { fontFamily: fonts.sans, fontSize: 15, fontWeight: '700', color: colors.moss, marginBottom: 4 },
  line: { fontFamily: fonts.sans, fontSize: 14, lineHeight: 21, color: colors.ink },
  hint: { fontFamily: fonts.sans, fontSize: 12.5, lineHeight: 18, color: colors.ink2 },
  error: { fontFamily: fonts.sans, fontSize: 13, lineHeight: 19, color: colors.clay },
});
