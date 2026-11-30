import { useEffect, useRef } from 'react';
import { onEntitlementsChanged } from '@/services/entitlementsEvents';

/**
 * D-ESS-01 (JP 30/11, contrat `30_11_2026/01_Contrat_Essai_Caleb.md` §9.1) — appelle `callback` quand
 * les droits du compte changent (année offerte Caleb activée), le temps du montage. La DERNIÈRE
 * version du callback est appelée (ref) : l'abonnement n'est pas refait à chaque rendu.
 */
export function useEntitlementsChanged(callback: () => void): void {
  const ref = useRef(callback);
  useEffect(() => {
    ref.current = callback;
  });
  useEffect(() => onEntitlementsChanged(() => ref.current()), []);
}
