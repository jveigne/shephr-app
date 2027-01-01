import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { getGiftAidStatus, type GiftAidStatus } from '@/services/giftAidApi';

/**
 * Accord Gift Aid du compte, relu au focus (JP 30/12). Échec, hors ligne ou serveur antérieur (404) : `null`, rien ne
 * s'affiche et le don reste possible (RG-RHO-32).
 */
export function useGiftAid() {
  const [status, setStatus] = useState<GiftAidStatus | null>(null);

  const reload = useCallback(async () => {
    try {
      const next = await getGiftAidStatus();
      setStatus(next);
      return next;
    } catch {
      return null;
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  return { status, reload };
}
