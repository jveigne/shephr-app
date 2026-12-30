import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Wordmark from '@/components/Wordmark';
import LangSwitch from '@/components/LangSwitch';
import Card from '@/components/Card';
import Field from '@/components/Field';
import Label from '@/components/Label';
import Button from '@/components/Button';
import { colors, fonts } from '@/theme';
import { notify } from '@/utils/dialogs';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import FirstPasswordChange from '@/components/auth/FirstPasswordChange';
import SocialSignInButtons from '@/components/auth/SocialSignInButtons';
import { pendingWritesOnPhone } from '@/services/offline/session';
import { routeAfterLogin as goAfterLogin } from '@/utils/authRouting';
import { isPasswordChangeRequired } from '@/utils/firstPasswordErrors';

/**
 * Connexion par adresse e-mail OU identifiant `prenom.nom` (JP 29/12, contrat 29_12_2026/02 §4) : le serveur juge, l'app
 * n'exige ni « @ » ni longueur. Mot de passe provisoire → étape « Choisissez votre mot de passe » dans la même carte.
 */
export default function LoginScreen() {
  const insets = useSafeAreaInsets();
  const { login } = useAuth();
  const { t } = useLanguage();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  /** Identifiant et mot de passe provisoire acceptés par le serveur : gardés en mémoire, le temps du changement. */
  const [provisional, setProvisional] = useState<{ identifier: string; password: string } | null>(null);

  // §10.3 : des saisies attendent sur ce téléphone, sans dire de qui (on ne sait pas encore qui se connecte).
  const [writesWaiting, setWritesWaiting] = useState(false);
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void pendingWritesOnPhone().then((v) => active && setWritesWaiting(v));
      return () => {
        active = false;
      };
    }, []),
  );

  const onSubmit = async () => {
    if (!email.trim() || !password) {
      notify(t('common.appName'), t('auth.checkEmailPassword'));
      return;
    }
    setLoading(true);
    try {
      const me = await login({ identifier: email.trim(), password });
      goAfterLogin(me);
    } catch (e: any) {
      if (isPasswordChangeRequired(e)) {
        setProvisional({ identifier: email.trim(), password });
        return;
      }
      // Sans e.response, la requête n'a pas atteint le backend (URL/réseau), ce n'est pas un 401.
      const msg = e?.response
        ? e.response.data?.message ?? t('auth.invalidCredentials')
        : t('auth.networkRequired');
      notify(t('auth.loginFailedTitle'), msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={styles.root}>
      <Hills />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        <ScrollView
          contentContainerStyle={[
            styles.scroll,
            { paddingTop: insets.top + 40, paddingBottom: insets.bottom + 24 },
          ]}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.topRow}>
            <Wordmark size={40} color={colors.mossDeep} />
            <LangSwitch />
          </View>

          <View style={{ flex: 1, minHeight: 40 }} />

          <Card style={styles.card}>
            {writesWaiting && !provisional && <Text style={styles.waiting}>{t('auth.pendingWrites')}</Text>}
            {provisional ? (
              <FirstPasswordChange
                identifier={provisional.identifier}
                currentPassword={provisional.password}
                onDone={goAfterLogin}
                onCancel={() => {
                  setProvisional(null);
                  setPassword('');
                }}
              />
            ) : (
              <>
                <Label style={{ marginBottom: 6 }}>{t('auth.welcome')}</Label>
                <Text style={styles.heading}>{t('auth.loginTitle')}</Text>

                {/* Apple (iOS) puis Google, au-dessus du formulaire ; rien sur web. */}
                <SocialSignInButtons onSignedIn={goAfterLogin} disabled={loading} />

                <View style={{ gap: 12 }}>
                  <View>
                    <Label style={{ marginBottom: 6 }}>{t('auth.email')}</Label>
                    <Field
                      value={email}
                      onChangeText={setEmail}
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="username"
                      textContentType="username"
                      keyboardType="email-address"
                      placeholder={t('auth.emailPlaceholder')}
                    />
                  </View>
                  <View>
                    <Label style={{ marginBottom: 6 }}>{t('auth.password')}</Label>
                    <Field
                      value={password}
                      onChangeText={setPassword}
                      secureTextEntry
                      placeholder={t('auth.passwordPlaceholder')}
                    />
                  </View>
                </View>

                <Button
                  label={t('auth.signIn')}
                  onPress={onSubmit}
                  loading={loading}
                  fullWidth
                  style={{ marginTop: 18 }}
                  iconRight={<Ionicons name="arrow-forward" size={18} color={colors.white} />}
                />

                <View style={styles.linksRow}>
                  {/* Mot de passe oublié (18/10/2026) : l'identifiant déjà saisi suit dans le parcours. */}
                  <Text
                    style={styles.linkSub}
                    onPress={() =>
                      router.push({
                        pathname: '/(auth)/forgot-password',
                        params: { identifier: email.trim() },
                      })
                    }
                    accessibilityRole="link"
                  >
                    {t('auth.forgotPassword')}
                  </Text>
                </View>

                <View style={styles.divider} />
                <View style={styles.signupRow}>
                  <Text style={styles.signupHint}>{t('auth.noAccount')}</Text>
                  <Text
                    style={styles.signupLink}
                    onPress={() => router.push('/(auth)/signup')}
                  >
                    {t('auth.newAccount')}
                    <Ionicons name="arrow-forward" size={14} color={colors.moss} />
                  </Text>
                </View>
              </>
            )}
          </Card>

          <Text style={styles.footer}>
            {t('auth.footer')}
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

function Hills() {
  return (
    <Svg
      viewBox="0 0 402 380"
      preserveAspectRatio="none"
      style={StyleSheet.absoluteFill as any}
    >
      <Defs>
        <LinearGradient id="hill1" x1="0" x2="0" y1="0" y2="1">
          <Stop offset="0" stopColor="#2E5142" />
          <Stop offset="1" stopColor="#1E3A2F" />
        </LinearGradient>
      </Defs>
      <Path
        d="M-10,210 C 80,150 160,260 240,210 S 380,150 420,200 L 420,400 L -10,400 Z"
        fill="url(#hill1)"
        opacity={0.18}
      />
      <Path
        d="M-10,260 C 60,200 180,310 260,250 S 380,220 420,260 L 420,400 L -10,400 Z"
        fill="#1E3A2F"
        opacity={0.09}
      />
      <Circle cx="300" cy="120" r="42" fill="#C9956B" opacity={0.55} />
      <Circle cx="300" cy="120" r="64" fill="#C9956B" opacity={0.18} />
    </Svg>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.parchment },
  scroll: {
    paddingHorizontal: 24,
    flexGrow: 1,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  tagline: {
    fontFamily: fonts.serif,
    fontStyle: 'italic',
    fontSize: 18,
    lineHeight: 26,
    color: colors.mossDeep,
    marginTop: 14,
    maxWidth: 260,
  },
  card: { paddingHorizontal: 20, paddingVertical: 22 },
  waiting: {
    fontFamily: fonts.sans,
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.earthDeep,
    backgroundColor: colors.paper2,
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
  },
  heading: {
    fontFamily: fonts.serif,
    fontSize: 26,
    color: colors.ink,
    marginBottom: 18,
    letterSpacing: -0.3,
  },
  linksRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 14,
  },
  linkSub: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink2 },
  linkAccent: {
    fontFamily: fonts.sans,
    fontSize: 13,
    fontWeight: '600',
    color: colors.earthDeep,
  },
  divider: {
    height: 1,
    backgroundColor: 'rgba(42,38,32,0.08)',
    marginTop: 18,
  },
  signupRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
    paddingTop: 16,
  },
  signupHint: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink2 },
  signupLink: {
    fontFamily: fonts.sans,
    fontSize: 13,
    fontWeight: '600',
    color: colors.moss,
  },
  footer: {
    textAlign: 'center',
    marginTop: 18,
    fontSize: 11.5,
    color: colors.ink3,
    letterSpacing: 0.5,
    fontFamily: fonts.sans,
  },
});
