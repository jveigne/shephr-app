import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View, type TextInputProps } from 'react-native';
import CheckRow from '@/components/CheckRow';
import Field from '@/components/Field';
import Label from '@/components/Label';
import { colors, fonts } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import type { GiftAidDonor, GiftAidLocalizedText, GiftAidText } from '@/services/giftAidApi';

/**
 * JP 30/12 (contrat 30_12_2026/02 §5.4, §8.2) — les deux morceaux d'un accord Gift Aid, partagés par la fenêtre du
 * donateur et l'écran du don d'un invité : le texte légal du serveur avec sa case, et les coordonnées.
 */

export function GiftAidConsent({
  text,
  checked,
  onToggle,
}: {
  text: GiftAidLocalizedText;
  checked: boolean;
  onToggle: () => void;
}) {
  const { t, language } = useLanguage();
  const [showEnglish, setShowEnglish] = useState(false);
  const isEnglish = language.toLowerCase().startsWith('en');
  const shown = isEnglish ? text.en : text.fr;
  return (
    <View style={{ gap: 12 }}>
      <Text style={styles.body}>{shown.boost}</Text>
      <CheckRow checked={checked} onToggle={onToggle} accessibilityLabel={`${shown.statement} ${shown.taxpayer}`}>
        <Text style={[styles.body, { color: colors.ink, fontWeight: '600' }]}>{shown.statement}</Text>
        <Text style={styles.body}>{shown.taxpayer}</Text>
      </CheckRow>
      <Notes text={shown} />
      {!isEnglish && (
        <View style={{ gap: 6 }}>
          <Text style={styles.note}>{t('giftAid.translationNote')}</Text>
          <Pressable
            onPress={() => setShowEnglish((v) => !v)}
            accessibilityRole="button"
            aria-expanded={showEnglish}
            hitSlop={8}
          >
            <Text style={styles.link}>{t(showEnglish ? 'giftAid.hideEnglish' : 'giftAid.showEnglish')}</Text>
          </Pressable>
          {showEnglish && (
            <View style={styles.english}>
              <Text style={styles.note}>{text.en.boost}</Text>
              <Text style={styles.note}>{text.en.statement}</Text>
              <Text style={styles.note}>{text.en.taxpayer}</Text>
              <Notes text={text.en} />
            </View>
          )}
        </View>
      )}
    </View>
  );
}

function Notes({ text }: { text: GiftAidText }) {
  return (
    <>
      {text.notes.map((n) => (
        <Text key={n} style={styles.note}>
          {n}
        </Text>
      ))}
    </>
  );
}

export function GiftAidDonorFields({
  donor,
  onChange,
  guest = false,
}: {
  donor: GiftAidDonor;
  onChange: (d: GiftAidDonor) => void;
  /** Invité sur l'appareil du trésorier : pas de remplissage automatique (ce serait l'adresse du trésorier). */
  guest?: boolean;
}) {
  const { t } = useLanguage();
  const fill = (
    autoComplete: TextInputProps['autoComplete'],
    textContentType: TextInputProps['textContentType'],
  ): TextInputProps =>
    guest
      ? { autoComplete: 'off', textContentType: 'none', importantForAutofill: 'no', autoCorrect: false }
      : { autoComplete, textContentType, autoCorrect: false };
  const input = (key: keyof GiftAidDonor, label: string, props: TextInputProps, hint?: string) => (
    <View>
      <Label style={{ marginBottom: 6 }}>{label}</Label>
      <Field
        value={donor[key]}
        onChangeText={(v) => onChange({ ...donor, [key]: v })}
        accessibilityLabel={label}
        accessibilityHint={hint}
        placeholder={hint}
        {...props}
      />
    </View>
  );
  return (
    <View style={{ gap: 12 }}>
      {input('title', t('giftAid.personTitle'), { maxLength: 4, ...fill('honorific-prefix', 'namePrefix') })}
      {input('firstName', t('giftAid.firstName'), {
        maxLength: 35, autoCapitalize: 'words', ...fill('given-name', 'givenName'),
      })}
      {input('lastName', t('giftAid.lastName'), {
        maxLength: 35, autoCapitalize: 'words', ...fill('family-name', 'familyName'),
      })}
      {input('addressLine1', t(guest ? 'guestGift.address' : 'giftAid.address'), {
        maxLength: 120, autoCapitalize: 'words', ...fill('address-line1', 'streetAddressLine1'),
      }, t('giftAid.addressHint'))}
      {input('postcode', t('giftAid.postcode'), {
        maxLength: 10, autoCapitalize: 'characters', ...fill('postal-code', 'postalCode'),
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { fontFamily: fonts.sans, fontSize: 13.5, lineHeight: 20, color: colors.ink2 },
  note: { fontFamily: fonts.sans, fontSize: 12, lineHeight: 18, color: colors.ink2 },
  link: { fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.earthDeep },
  english: { gap: 8, padding: 12, borderRadius: 12, backgroundColor: colors.paper2 },
});
