import React from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Button from '@/components/Button';
import { colors, fonts } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import { contactWhatsapp, useContactSettings } from '@/services/contactApi';

/**
 * JP 30/12 : un identifiant n'est pas toujours une adresse e-mail. Sans e-mail, la personne écrit à
 * l'administrateur sur WhatsApp ; il génère un code au back-office et le lui envoie.
 * Affiché à TOUT LE MONDE : le montrer seulement aux comptes sans e-mail révélerait qu'un compte existe.
 */
export default function ResetCodeHelp({ identifier, onNewCode }: {
  identifier: string;
  /** Saisie fermée (code expiré, trop d'essais) : la rouvre pour un nouveau code reçu par WhatsApp. */
  onNewCode?: () => void;
}) {
  const { t } = useLanguage();
  useContactSettings();
  const id = identifier.trim();
  const text = id ? t('passwordReset.whatsappText', { identifier: id }) : t('passwordReset.whatsappTextNoId');
  return (
    <View style={styles.box}>
      <Text style={styles.title}>{t('passwordReset.noEmailTitle')}</Text>
      <Text style={styles.body}>{t('passwordReset.noEmail')}</Text>
      <Button
        label={t('passwordReset.askWhatsapp')}
        variant="soft"
        fullWidth
        height={48}
        onPress={() => Linking.openURL(contactWhatsapp(text)).catch(() => {})}
        iconLeft={<Ionicons name="logo-whatsapp" size={18} color={colors.mossDeep} />}
      />
      {onNewCode && (
        <Button label={t('passwordReset.enterNewCode')} variant="ghost" fullWidth height={48} onPress={onNewCode} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: 8,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.hairStrong,
    backgroundColor: colors.paper2,
  },
  title: { fontFamily: fonts.sans, fontSize: 14, fontWeight: '600', color: colors.ink },
  body: { fontFamily: fonts.sans, fontSize: 13, lineHeight: 19, color: colors.ink2 },
});
