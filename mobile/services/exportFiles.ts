import { Platform } from 'react-native';
import { Directory, Paths } from 'expo-file-system';

/**
 * JP 30/12 (contrat 30_12_2026/02 §13) — un export de dons porte des noms, l'export Gift Aid des ADRESSES : il ne doit
 * pas rester en clair sur un téléphone prêté ou après une déconnexion. Tous passent par ce seul sous-dossier du cache,
 * vidé avant chaque export, à la déconnexion et au démarrage. Même principe que `documents-share`.
 */
const EXPORT_DIR = 'donation-exports';

export function exportDirectory(): Directory {
  return new Directory(Paths.cache, EXPORT_DIR);
}

/** Ne lève jamais : une panne de fichiers ne bloque ni la déconnexion ni le démarrage. */
export function purgeExportFiles(): void {
  if (Platform.OS === 'web') return; // le navigateur garde lui-même ses téléchargements
  try {
    const dir = exportDirectory();
    if (dir.exists) dir.delete();
  } catch {
    // Nouvel essai au prochain démarrage.
  }
}
