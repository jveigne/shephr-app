import { useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * JP 29/12 (contrat 29_12_2026/02 §3.6) — INTERRUPTEUR « Offres actives », piloté depuis le back-office et lu dans
 * `GET /api/church/auth/me` ou `GET /api/app/contact` (`offersEnabled`). Module sans dépendance d'écran : les services
 * hors ligne le lisent aussi.
 *
 * <p>Valeur : la dernière réponse du serveur ; à défaut la dernière gardée sur le téléphone ; à défaut `false` (rien
 * n'est verrouillé). Une réponse SANS le champ vient d'un serveur antérieur, où les offres existent : `true`. Une
 * absence de réponse ne change rien.
 *
 * <p>`false` : aucun verrou, essai ni cadenas d'offre, et les verrous gardés sur le téléphone (`lead.locks`,
 * `pilotLock`, listes `entitled`) sont IGNORÉS, pas effacés : rouvrir les offres les fait reprendre. Le droit de lire
 * reste jugé par le serveur (rôle, rattachement, chaîne) : un 403 est alors un refus ordinaire.
 */

export const OFFERS_STORAGE_KEY = 'shephr.offersEnabled';

let value = false;
/** Une valeur est connue (gardée ou reçue). */
let known = false;
/** Le serveur a répondu depuis le lancement : la valeur gardée ne doit plus l'écraser. */
let fromServer = false;
/** Coupure apprise avant que quiconque n'écoute (réponse arrivée pendant le démarrage) : rendue au premier abonné. */
let openedUnseen = false;
const listeners = new Set<() => void>();
const openedListeners = new Set<() => void>();

/** Lecture synchrone (services, fonctions de rendu). */
export function offersEnabled(): boolean {
  return value;
}

function set(next: boolean): void {
  const wasOpen = known && !value;
  const changed = value !== next;
  known = true;
  value = next;
  if (changed) listeners.forEach((l) => l());
  // Offres coupées (ou apprises coupées pour la première fois) : ce que les verrous cachaient est à télécharger.
  if (!next && !wasOpen && fromServer) {
    if (openedListeners.size === 0) openedUnseen = true;
    else openedListeners.forEach((l) => l());
  }
}

/** Au lancement, avant le premier écran : la dernière valeur gardée. Ne lève jamais. */
export async function loadOffersSwitch(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(OFFERS_STORAGE_KEY);
    if (!fromServer && (raw === 'true' || raw === 'false')) set(raw === 'true');
  } catch {
    // Stockage illisible : la valeur par défaut (rien de verrouillé) reste.
  }
}

/** À chaque réponse REÇUE qui porte (ou devrait porter) le champ. */
export function applyOffersFromResponse(body: unknown): void {
  if (!body || typeof body !== 'object') return;
  const raw = (body as { offersEnabled?: unknown }).offersEnabled;
  const next = typeof raw === 'boolean' ? raw : true;
  fromServer = true;
  set(next);
  void AsyncStorage.setItem(OFFERS_STORAGE_KEY, String(next)).catch(() => undefined);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Prévenu quand le serveur dit que les offres viennent d'être coupées (§10.4 : paquets à recharger). */
export function onOffersOpened(listener: () => void): () => void {
  openedListeners.add(listener);
  if (openedUnseen) {
    openedUnseen = false;
    listener();
  }
  return () => {
    openedListeners.delete(listener);
  };
}

export function useOffersEnabled(): boolean {
  return useSyncExternalStore(subscribe, offersEnabled, offersEnabled);
}
