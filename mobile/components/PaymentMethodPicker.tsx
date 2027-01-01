import React from 'react';
import { StyleSheet, Text, View, Pressable } from 'react-native';
import Label from '@/components/Label';
import { colors, fonts } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import { PAYMENT_METHODS, type PaymentMethod } from '@/services/donationApi';

/**
 * JP 30/12 (retour de Rhoda, contrat 30_12_2026/02 §8.1) — comment un don DÉJÀ REMIS l'a été. Une information pour le
 * trésorier, aucun encaissement. Rien n'est présélectionné ; retoucher le choix actif l'enlève ; jamais bloquant.
 */
export default function PaymentMethodPicker({
  value,
  onChange,
  hint,
}: {
  value: PaymentMethod | null;
  onChange: (m: PaymentMethod | null) => void;
  hint?: string;
}) {
  const { t } = useLanguage();
  return (
    <View style={{ marginTop: 22 }}>
      <Label>{t('declare.payment.label')}</Label>
      <Text style={styles.hint}>{hint ?? t('declare.payment.hint')}</Text>
      <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel={t('declare.payment.label')}>
        {PAYMENT_METHODS.map((m) => {
          const on = m === value;
          return (
            <Pressable
              key={m}
              onPress={() => onChange(on ? null : m)}
              accessibilityRole="radio"
              aria-checked={on}
              style={[styles.option, on && styles.optionOn]}
            >
              <Text style={[styles.label, on && styles.labelOn]}>{t(`declare.payment.methods.${m}`)}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  hint: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, marginTop: 4 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  option: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.hair,
    backgroundColor: colors.paper,
  },
  optionOn: { backgroundColor: colors.moss, borderColor: colors.mossDeep },
  label: { fontFamily: fonts.sans, fontSize: 14, fontWeight: '600', color: colors.ink2 },
  labelOn: { color: colors.white },
});
