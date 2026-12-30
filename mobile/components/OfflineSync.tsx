import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useAuth } from '@/contexts/AuthContext';
import { loadContactSettings } from '@/services/contactApi';
import { emitEntitlementsChanged } from '@/services/entitlementsEvents';
import { onOffersOpened } from '@/services/offersSwitch';
import { getNetworkSnapshot, subscribeNetwork } from '@/services/offline/network';
import { runSync } from '@/services/offline/orchestrator';
// D-HL (JP 07/12, lot OFF-1) — enregistrements par effet de bord, AVANT toute prise de possession d'un compte :
// tâches de téléchargement du paquet Étude (état puis contenu), gestionnaire de file de l'Étude, crochets de compte
// (chargement du paquet et des enregistrements locaux, migration du brouillon D-ETU-11).
import '@/services/offline/studyPackage';
import '@/services/offline/studyLocal';
import '@/services/offline/studySync';
// D-HL-15 (JP 07/12, avenant A1) — lots OFF-2..5 : enregistrements par effet de bord (gestionnaire de file, tâches de
// téléchargement, crochets de compte). Un fichier par lot ; rien d'autre ne s'ajoute ici.
// D-HL-34 (JP 08/12) — OFF-6 : budget de stockage adaptatif (aucune tâche : abonnements).
import '@/services/offline/storage';
import '@/services/offline/events';
import '@/services/offline/assembly';
import '@/services/offline/goals';
import '@/services/offline/care';
import '@/services/offline/teaching';
import '@/services/offline/documents';
// D-HL-37 (JP 08/12) — OFF-6 : lectures de pilotage (tâche lead.pack).
import '@/services/offline/lead';
import { selfCheckStudyScoring } from '@/utils/studyScoring';

/** Relecture de l'interrupteur des offres au retour au premier plan : au plus toutes les 5 minutes. */
const SWITCH_REREAD_MS = 5 * 60_000;

// D-HL-03 (JP 07/12) — en développement, le portage de la notation rejoue les cas S1..S17 (§9.4) une fois au démarrage.
if (__DEV__) {
  const scoringErrors = selfCheckStudyScoring();
  scoringErrors.forEach((e) => console.error('[studyScoring] écart avec la notation du serveur :', e));
}

/**
 * D-HL-11 (JP 07/12, lot OFF-0) — DÉCLENCHEURS de l'orchestrateur hors ligne (contrat 07_12_2026/02 §3.6). Ne rend
 * rien. Monté dans `app/_layout.tsx` sous `AuthProvider`. D-HL-15 (JP 07/12) : il remplace `EventQueueSync` (lot OFF-2)
 * et `TeachingProgressSync` (lot OFF-5), absorbés par la file générique.
 *
 * <ul>
 *   <li>montage avec un compte → `runSync('start')` ;</li>
 *   <li>retour au premier plan → `runSync('foreground')` ;</li>
 *   <li>NetInfo : passage hors ligne → en ligne → `runSync('network')`.</li>
 * </ul>
 * La connexion (`notifyLogin`, appelé par `applySession`), l'écriture (`touchOutbox`, anti-rebond 1,5 s) et « Mettre à
 * jour maintenant » appellent `runSync` d'eux-mêmes. L'orchestrateur décide s'il télécharge (au plus une fois par
 * intervalle) : ces déclencheurs peuvent être fréquents sans coût.
 */
export default function OfflineSync() {
  const { ready, token, me } = useAuth();
  const userId = me?.id ?? null;
  const active = ready && !!token && !!userId;

  // JP 29/12 (contrat 29_12_2026/02 §3.6 / §10.4) : interrupteur « Offres actives » relu au premier plan et au retour du
  // réseau (`/api/app/contact`, public et léger) ; coupé, les paquets sont rechargés et les écrans ouverts se relisent.
  useEffect(() => {
    let last = Date.now(); // lu une première fois par `app/_layout.tsx`
    const reread = () => {
      if (!getNetworkSnapshot().netOnline || Date.now() - last < SWITCH_REREAD_MS) return;
      last = Date.now();
      void loadContactSettings();
    };
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') reread();
    });
    let wasNetOnline = getNetworkSnapshot().netOnline;
    const unsubscribeNet = subscribeNetwork(() => {
      const netOnline = getNetworkSnapshot().netOnline;
      if (netOnline && !wasNetOnline) {
        last = 0;
        reread();
      }
      wasNetOnline = netOnline;
    });
    const unsubscribeOffers = onOffersOpened(() => {
      emitEntitlementsChanged();
      void runSync('manual');
    });
    return () => {
      appState.remove();
      unsubscribeNet();
      unsubscribeOffers();
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    // Avant la liaison de la session (claim en cours), l'orchestrateur garde la demande et la lance à la liaison.
    void runSync('start');

    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') void runSync('foreground');
    });

    let wasNetOnline = getNetworkSnapshot().netOnline;
    const unsubscribeNet = subscribeNetwork(() => {
      const netOnline = getNetworkSnapshot().netOnline;
      if (netOnline && !wasNetOnline) void runSync('network');
      wasNetOnline = netOnline;
    });

    return () => {
      appState.remove();
      unsubscribeNet();
    };
  }, [active, userId, token]);

  return null;
}
