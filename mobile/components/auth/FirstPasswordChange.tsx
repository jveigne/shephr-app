import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Button from '@/components/Button';
import Field from '@/components/Field';
import Label from '@/components/Label';
import { colors, fonts } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import type { MeResponse } from '@/services/authApi';
import { FIRST_PASSWORD_MIN, firstPasswordErrorMessage } from '@/utils/firstPasswordErrors';

/**
 * JP 29/12 (contrat 29_12_2026/02 §4.2) — CHANGEMENT OBLIGATOIRE du mot de passe provisoire remis par
 * l'administrateur, étape de l'écran de connexion : le serveur a répondu 422 `PASSWORD_CHANGE_REQUIRED` sans jeton,
 * aucune session n'existe tant qu'il n'est pas changé. Demande le réseau. Le provisoire reste en MÉMOIRE de l'écran
 * (jamais dans une route, le stockage ni un journal). Les saisies gardées sur le téléphone ne sont pas touchées.
 */
export default function FirstPasswordChange({
  identifier,
  currentPassword,
  onDone,
  onCancel,
}: {
  identifier: string;
  currentPassword: string;
  onDone: (me: MeResponse | null) => void;
  onCancel: () => void;
}) {
  const { t } = useLanguage();
  const { changeFirstPassword } = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tooShort = password.length > 0 && password.length < FIRST_PASSWORD_MIN;
  const mismatch = confirm.length > 0 && confirm !== password;
  const same = password.length > 0 && password === currentPassword;
  const valid = password.length >= FIRST_PASSWORD_MIN && confirm === password && !same;

  const onSubmit = async () => {
    if (!valid || saving) return;
    setSaving(true);
    setError(null);
    let me: MeResponse | null;
    try {
      me = await changeFirstPassword({ identifier, currentPassword, newPassword: password });
    } catch (e) {
      setError(firstPasswordErrorMessage(e, t));
      setSaving(false);
      return;
    }
    onDone(me);
  };

  return (
    <View>
      <Text style={styles.title}>{t('auth.firstPassword.title')}</Text>
      <Text style={styles.hint}>{t('auth.firstPassword.hint')}</Text>
      <View style={{ gap: 12, marginTop: 16 }}>
        <View>
          <Label style={{ marginBottom: 6 }}>{t('passwordReset.newPassword')}</Label>
          <Field
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCapitalize="none"
            textContentType="newPassword"
            autoComplete="new-password"
            placeholder={t('auth.firstPassword.placeholder')}
          />
          {tooShort && <Text style={styles.error}>{t('auth.firstPassword.errors.PASSWORD_TOO_SHORT')}</Text>}
          {same && <Text style={styles.error}>{t('auth.firstPassword.errors.PASSWORD_UNCHANGED')}</Text>}
        </View>
        <View>
          <Label style={{ marginBottom: 6 }}>{t('passwordReset.confirmPassword')}</Label>
          <Field
            value={confirm}
            onChangeText={setConfirm}
            secureTextEntry
            autoCapitalize="none"
            textContentType="newPassword"
            autoComplete="new-password"
            placeholder={t('passwordReset.confirmPasswordPlaceholder')}
            onSubmitEditing={onSubmit}
          />
          {mismatch && <Text style={styles.error}>{t('passwordReset.passwordsMismatch')}</Text>}
        </View>
      </View>
      {!!error && <Text style={styles.error}>{error}</Text>}
      <Button
        label={t('auth.firstPassword.submit')}
        onPress={onSubmit}
        loading={saving}
        disabled={!valid || saving}
        fullWidth
        style={{ marginTop: 18 }}
      />
      <Button label={t('common.cancel')} variant="ghost" onPress={onCancel} disabled={saving} fullWidth height={44} style={{ marginTop: 8 }} />
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: fonts.serif, fontSize: 24, color: colors.ink, letterSpacing: -0.3 },
  hint: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink2, lineHeight: 20, marginTop: 6 },
  error: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.clay, lineHeight: 18, marginTop: 6 },
});
