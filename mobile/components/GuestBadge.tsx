import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { colors, fonts } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';

/** Marque « Invité » d'un don enregistré par le trésorier pour une personne sans compte (JP 30/12). */
export default function GuestBadge() {
  const { t } = useLanguage();
  return <Text style={styles.badge}>{t('guestGift.badge')}</Text>;
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: 'flex-start',
    marginTop: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 99,
    overflow: 'hidden',
    fontFamily: fonts.sans,
    fontSize: 11,
    fontWeight: '700',
    color: colors.mossDeep,
    backgroundColor: colors.mossTint,
  },
});
