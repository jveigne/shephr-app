import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Lot « FIN » (JP 06/11, contrat 06/11 §11.1) — réglage de l'APPAREIL de la liseuse des enseignements : la taille du
 * texte (pas du compte).
 *
 * <p>D-HL-26 (JP 07/12, lot OFF-5, contrat 07_12_2026/04 §8.2) : le texte gardé, le parcours et la file d'avancement
 * ont quitté ce fichier pour le socle hors ligne (`services/offline/teachingLocal.ts` — ressources `teaching.*` par
 * compte, file générique `teaching.progress` ; migration des anciennes clés dans `services/offline/teaching.ts`). Seule
 * la taille du texte reste ici, clé d'appareil inchangée.
 */

const FONT_SIZE_KEY = 'shephr.teaching.fontSize.v1';

export async function readReaderFontSize(): Promise<number | null> {
  try {
    const raw = await AsyncStorage.getItem(FONT_SIZE_KEY);
    const value = raw ? (JSON.parse(raw) as unknown) : null;
    return typeof value === 'number' ? value : null;
  } catch {
    return null;
  }
}

export async function writeReaderFontSize(size: number): Promise<void> {
  try {
    await AsyncStorage.setItem(FONT_SIZE_KEY, JSON.stringify(size));
  } catch {
    // Stockage plein : le réglage n'est qu'un confort.
  }
}
