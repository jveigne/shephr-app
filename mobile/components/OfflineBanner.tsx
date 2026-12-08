import React, { ReactNode, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, fonts } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { offlineDateParams, useSyncStatus, type SyncStatus } from '@/services/offline/syncStatus';

/**
 * D-HL-11 (JP 07/12, lot OFF-0) — BANDEAU GLOBAL du hors ligne (contrat 07_12_2026/02 §3.7) : « Hors ligne — N
 * modifications en attente de synchronisation », « Hors ligne — données du {date} », « Synchronisation… », refus à
 * lire… Un appui ouvre l'écran « Synchronisation » (`app/sync.tsx`).
 *
 * <p>Rendu AU-DESSUS du `Stack` racine (`app/_layout.tsx`) : il est donc visible sur tous les écrans, onglets ET
 * écrans `study/*` du Stack (un composant des onglets, comme `NotificationGate`, ne s'y verrait pas). Visible, il
 * prend l'encart haut, et le `Stack` reçoit un contexte d'encarts dont `top = 0` : `ScreenShell` (qui lit
 * `useSafeAreaInsets`) ne double pas l'encart. Masqué, il ne rend rien et ne touche pas au contexte. Jamais sur les
 * écrans `(auth)` ni sans compte.
 */

interface Line {
  key: string;
  params?: Record<string, string | number>;
  background: string;
}

/** La PREMIÈRE ligne vraie du tableau du §3.7. */
function bannerLine(s: SyncStatus, dateAt: (iso: string) => string): Line | null {
  // Revue OFF-1 (JP 07/12) : en ligne, l'envoi d'une saisie (passage `write`) ne fait pas apparaître le bandeau.
  if (s.syncing && !(s.online && s.quietSync)) return { key: 'offline.banner.syncing', background: colors.mossSoft };
  if (!s.online && s.pendingCount > 0) {
    return { key: 'offline.banner.pending', params: { count: s.pendingCount }, background: colors.ink };
  }
  if (!s.online && s.lastFullSyncAt) {
    return { key: 'offline.banner.dataFrom', params: { date: dateAt(s.lastFullSyncAt) }, background: colors.ink };
  }
  if (!s.online) return { key: 'offline.banner.noData', background: colors.ink };
  if (s.sessionExpired && s.pendingCount > 0) return { key: 'offline.banner.sessionExpired', background: colors.clay };
  // D-HL-15 (JP 07/12, avenant A1) : les refus de toutes les files sont dans la file générique.
  const refused = s.rejectedCount;
  if (refused > 0) return { key: 'offline.banner.rejected', params: { count: refused }, background: colors.clay };
  // En ligne : seulement ce qui a déjà échoué une fois (pas l'écriture qui part dans la seconde).
  if (s.stuckCount > 0) {
    return { key: 'offline.banner.pendingOnline', params: { count: s.pendingCount }, background: colors.ink2 };
  }
  return null;
}

const BAR_HEIGHT = 28;

/**
 * Bandeau + enveloppe du `Stack` (`children`). L'arbre garde TOUJOURS la même forme (bandeau facultatif en frère
 * précédent, fournisseur d'encarts toujours présent) : faire apparaître ou disparaître le bandeau ne doit jamais
 * remonter le `Stack`, ce qui perdrait la navigation en cours.
 */
export default function OfflineBanner({ children }: { children: ReactNode }) {
  const { token, me } = useAuth();
  const segments = useSegments();
  const status = useSyncStatus();
  const { t } = useLanguage();
  const insets = useSafeAreaInsets();
  const signedIn = !!token && !!me?.id;
  const onAuthScreen = segments[0] === '(auth)';
  const onSyncScreen = segments[0] === 'sync';
  const line =
    signedIn && !onAuthScreen
      ? bannerLine(status, (iso) => {
          const p = offlineDateParams(iso);
          return p ? t('offline.dateAt', p) : '';
        })
      : null;
  // Visible, le bandeau occupe l'encart haut : le Stack reçoit top = 0. Masqué, le contexte est transmis tel quel.
  const visible = line !== null;
  const innerInsets = useMemo(() => (visible ? { ...insets, top: 0 } : insets), [insets, visible]);
  return (
    <View style={styles.frame}>
      {/* Fond sombre : le texte de la barre d'état passe en clair tant que le bandeau est là. */}
      {line ? <StatusBar style="light" /> : null}
      {line ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            if (!onSyncScreen) router.push('/sync');
          }}
          style={[styles.bar, { backgroundColor: line.background, paddingTop: insets.top, height: BAR_HEIGHT + insets.top }]}
        >
          <Text style={styles.text} numberOfLines={1}>
            {t(line.key, line.params)}
          </Text>
        </Pressable>
      ) : null}
      <SafeAreaInsetsContext.Provider value={innerInsets}>{children}</SafeAreaInsetsContext.Provider>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1 },
  bar: {
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  text: {
    fontFamily: fonts.sans,
    fontSize: 12,
    color: colors.parchment,
  },
});
