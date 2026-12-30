import React, { useEffect, useState } from 'react';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useFonts } from 'expo-font';
import {
  Fraunces_400Regular,
  Fraunces_500Medium,
  Fraunces_600SemiBold,
} from '@expo-google-fonts/fraunces';
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
} from '@expo-google-fonts/inter';
import {
  JetBrainsMono_400Regular,
  JetBrainsMono_500Medium,
} from '@expo-google-fonts/jetbrains-mono';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { AuthProvider } from '@/contexts/AuthContext';
import { LanguageProvider } from '@/contexts/LanguageContext';
import PushBridge from '@/components/push/PushBridge';
import OfflineSync from '@/components/OfflineSync';
import OfflineBanner from '@/components/OfflineBanner';
import { loadContactSettings } from '@/services/contactApi';
import { loadOffersSwitch } from '@/services/offersSwitch';
import { configureGoogleSignIn } from '@/services/socialSignIn';

SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  const [appReady, setAppReady] = useState(false);
  const [fontsLoaded] = useFonts({
    Fraunces: Fraunces_400Regular,
    Fraunces_500Medium,
    Fraunces_600SemiBold,
    Inter: Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    JetBrainsMono: JetBrainsMono_400Regular,
    JetBrainsMono_500Medium,
  });

  useEffect(() => {
    (async () => {
      try {
        await import('@/utils/i18n/i18n');
      } catch (e) {
        console.error('i18n init failed', e);
      }
      // JP 29/12 (contrat 29_12_2026/02 §3.6) : avant le premier écran, pour qu'aucun verrou d'offre ne clignote.
      await loadOffersSwitch();
      setAppReady(true);
    })();
  }, []);

  // Coordonnées de support pilotées depuis le back-office : on les récupère au démarrage.
  // L'appel ne bloque PAS l'ouverture de l'app — en cas d'échec, le repli codé en dur sert.
  useEffect(() => { void loadContactSettings(); }, []);

  // Connexion Google : le SDK se configure une fois au démarrage (rien sur web, ni tant que les
  // client IDs de `app.json` sont les valeurs factices REMPLACER_...).
  useEffect(() => { configureGoogleSignIn(); }, []);

  useEffect(() => {
    if (appReady && fontsLoaded) {
      SplashScreen.hideAsync().catch(() => {});
    }
  }, [appReady, fontsLoaded]);

  if (!appReady || !fontsLoaded) {
    return null;
  }

  return (
    <SafeAreaProvider>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <LanguageProvider>
          <AuthProvider>
            <StatusBar style="dark" />
            {/* Lot N4b (J-3 14/09) — push Expo : enregistrement de l'appareil, canaux Android,
                routage du tap, invitation d'activation. Sous `AuthProvider` parce qu'il suit la
                connexion et la déconnexion ; il ne rend rien tant qu'il n'y a rien à demander, et
                il ne bloque JAMAIS le démarrage — sans clé APNs ni `google-services.json`,
                l'application s'ouvre et la file in-app fonctionne à l'identique. */}
            <PushBridge />
            {/* D-HL-11 (JP 07/12, lot OFF-0) — orchestrateur hors ligne : envois puis téléchargements, au démarrage,
                au retour au premier plan, au retour du réseau. Ne rend rien. D-HL-15 : il remplace l'ancien
                `EventQueueSync` du lot E6 (14/10, RG-ACT-08) et le `TeachingProgressSync` du lot FIN. */}
            <OfflineSync />
            {/* D-HL-11 — bandeau global « Hors ligne… / Synchronisation… » AU-DESSUS du Stack : visible sur tous les
                écrans, onglets et `study/*` compris ; il prend l'encart haut quand il est affiché. */}
            <OfflineBanner>
            <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: '#E8DCC4' } }}>
              <Stack.Screen name="index" />
              <Stack.Screen name="(auth)" />
              <Stack.Screen name="(tabs)" options={{ gestureEnabled: false }} />
              <Stack.Screen
                name="declare"
                options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
              />
              <Stack.Screen name="donation/[id]" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen
                name="donation/edit/[id]"
                options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
              />
              <Stack.Screen name="structure" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="membres" options={{ animation: 'slide_from_right' }} />
              {/* Lot HIE (D-HIE-01, JP 28/10) : la Hiérarchie en trois sous-pages — « But
                  quinquennal » (arrivée de la tuile), « Mon leadership » (remplace l'ancien écran
                  `superviseur`, supprimé) et « Vie de mon leadership » (offre Caleb). */}
              <Stack.Screen name="hierarchie/index" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="hierarchie/leadership" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="hierarchie/vie" options={{ animation: 'slide_from_right' }} />
              {/* Réglages des notifications — hors onglets : on y vient du Profil, et la
                  catégorie « Rappels » de N4a y a son interrupteur. */}
              <Stack.Screen name="notification-settings" options={{ animation: 'slide_from_right' }} />
              {/* Évènements (plan 14/10, §6.3) : déclarer une action s'ouvre en modale, comme
                  « Déclarer un don » ; « Mes actions » se pousse depuis la droite. */}
              <Stack.Screen
                name="events/declare"
                options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
              />
              <Stack.Screen name="events/mine" options={{ animation: 'slide_from_right' }} />
              {/* Lot E7 : programmer s'ouvre en modale, comme déclarer ; le détail d'un
                  évènement (agenda, « Mes actions ») se pousse depuis la droite. */}
              <Stack.Screen
                name="events/plan"
                options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
              />
              <Stack.Screen name="events/[id]" options={{ animation: 'slide_from_right' }} />
              {/* Documents (plan 18/10, §6.3) : le lecteur d'un lien universel `/d/{slug}` — atteint
                  aussi sans session (aperçu + mur, RG-DOC-01) — et l'espace Documents de l'accueil
                  (D-DOC-14) se poussent depuis la droite. */}
              <Stack.Screen name="d/[slug]" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="documents/index" options={{ animation: 'slide_from_right' }} />
              {/* Étude de l'assemblée (plan 21/10, §6.3) : accueil de la tuile, séance (un écran
                  en trois temps), résultats et avancement se poussent depuis la droite. */}
              <Stack.Screen name="study/index" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="study/session/[id]" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="study/results/[id]" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="study/progress" options={{ animation: 'slide_from_right' }} />
              {/* D-HL-01 / D-HL-08 (JP 07/12, lot OFF-1) : copie ou séance née sur le téléphone (hors ligne). */}
              <Stack.Screen name="study/local/[clientId]" options={{ animation: 'slide_from_right' }} />
              {/* Enseignements individuels (lot FIN, D-FIN-12 / D-FIN-13, JP 06/11) : tuile, parcours, chapitre. */}
              <Stack.Screen name="teaching/index" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="teaching/course/[id]" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="teaching/chapter/[id]" options={{ animation: 'slide_from_right' }} />
              {/* D-OFF-10 (JP 27/10) : l'écran « Mes factures » (lot ABO5) est retiré — aucun
                  montant dans l'app ; factures par email (PDF) et sur le web « Mes abonnements ». */}
              {/* D-HL-11 (JP 07/12) : écran « Synchronisation / Non synchronisé », ouvert par le bandeau. */}
              <Stack.Screen name="sync" options={{ animation: 'slide_from_right' }} />
            </Stack>
            </OfflineBanner>
          </AuthProvider>
        </LanguageProvider>
      </GestureHandlerRootView>
    </SafeAreaProvider>
  );
}
