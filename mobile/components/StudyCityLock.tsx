import React from 'react';
import FeatureLock from '@/components/FeatureLock';
import { useLanguage } from '@/contexts/LanguageContext';

/**
 * Verrou de l'offre NÉHÉMIE (« le suivi de toute ma ville », plan `EGLISE_VILLE`, axe GÉOGRAPHIQUE).
 *
 * <p>Affiché à la place du contenu sur un 403 `MODULE_ACCESS_DENIED` dont le `moduleCode` est un code
 * de droit de ville — `ETUDE_SUIVI` (suivi de l'étude, contrat 27/10 §9.1) ou, depuis le lot
 * « Offres Caleb / Néhémie », `EVENEMENTS_SUIVI` (statistiques d'Évènements à l'intérieur d'une
 * ville, D-OFF-12) — ou pour une ville `entitled = false` de `GET /study/localities` (§9.3).
 *
 * <p>D-OFF-09 (JP 27/10) : un seul texte, quel que soit `canSubscribe` — titre « Suivi de la ville »,
 * texte « Cette fonctionnalité n'est pas activée pour votre église. ». Plus aucune mention du web,
 * d'un abonnement ou d'un paiement (l'ancien `study.city.lock.webOnly` est supprimé).
 * D-OFF-11 (JP 27/10) : lien « En savoir plus » vers `/offres?offer=nehemie`, porté par
 * `FeatureLock` — aucun prix, aucun bouton « S'abonner », aucun champ de code.
 *
 * <p>D-ESS-16 (JP 30/11, avenant `30_11_2026/02_Avenant_Essai_Nehemie_Josue.md` §8.1) : avec
 * `localityId` (la ville verrouillée), le verrou propose au-dessus de « En savoir plus » le bouton
 * « Activer l'offre Néhémie pour 1 an — {ville} » quand le serveur dit l'essai disponible
 * (`GET /entitlements?nodeId=` › `trialAvailable`) — compact compris (l'app n'a pas d'autre chemin).
 * Toujours AUCUN prix. Coordinateur : bouton Josué en premier [J], après la fusion de `feat/conf-pays`
 * (garder alors `offer = isNationalCoordinator(me) ? 'national' : 'nehemie'`, avenant 02 §0 n°4).
 */
export default function StudyCityLock({ compact, localityId }: { compact?: boolean; localityId?: string | null }) {
  const { t } = useLanguage();
  return (
    <FeatureLock
      compact={compact}
      offer="nehemie"
      localityId={localityId}
      title={t('study.city.lock.title')}
      body={t('study.city.lock.notActivated')}
    />
  );
}
