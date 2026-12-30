import { useSyncExternalStore } from 'react';

/**
 * Interrupteur « Offres actives » de la plateforme — JP 29/12, contrat 29_12_2026/02 §3.6.
 *
 * ON : verrous, essais, prix et caisse, comme avant. OFF (défaut après migration) : tout est ouvert ;
 * les composants d'offre ne rendent rien et ne laissent AUCUN message à la place.
 *
 * Source : `offersEnabled` de `/me` et de `/api/app/contact` (public), à défaut la dernière valeur
 * enregistrée, à défaut `false`. Une réponse SANS le champ vient d'un serveur antérieur, qui applique
 * encore les offres : elle vaut `true`. Une ABSENCE de réponse ne change rien.
 */
const STORAGE_KEY = 'shephr.offersEnabled';

function readSaved(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

let enabled = readSaved();
const listeners = new Set<() => void>();

/** Valeur courante, pour le code hors composant (intercepteur, lecture des 403). */
export const offersEnabled = (): boolean => enabled;

/** À appeler sur chaque réponse de `/me` ou de `/api/app/contact` (jamais sur un échec). */
export function noteOffers(payload: { offersEnabled?: boolean }): void {
  const next = payload.offersEnabled ?? true;
  try {
    window.localStorage.setItem(STORAGE_KEY, String(next));
  } catch {
    // stockage indisponible : la valeur vaut pour cette session
  }
  if (next === enabled) return;
  enabled = next;
  listeners.forEach((l) => l());
}

export function subscribeOffers(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOffersEnabled(): boolean {
  return useSyncExternalStore(subscribeOffers, offersEnabled);
}
