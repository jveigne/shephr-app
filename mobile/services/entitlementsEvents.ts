/**
 * Signal « les droits du compte ont changé » — lot « ESS » (JP 30/11, contrat
 * `30_11_2026/01_Contrat_Essai_Caleb.md` §8.2 / §9.1).
 *
 * D-ESS-01 (JP 30/11) : après l'activation de l'année offerte Caleb, chaque écran qui montre un verrou
 * Caleb relit ses données (droits personnels, assemblées, fiches, résultats) — déverrouillage sans
 * relancer l'app. Pas de react-query sur mobile : simple liste d'écouteurs en mémoire.
 */
const listeners = new Set<() => void>();

/** Prévient tous les écrans abonnés (un écouteur qui lève n'empêche pas les autres). */
export function emitEntitlementsChanged(): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // un écran défaillant ne bloque pas les autres
    }
  }
}

/** Abonnement ; renvoie la fonction de désabonnement. */
export function onEntitlementsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
