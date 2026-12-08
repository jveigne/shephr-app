import AsyncStorage from '@react-native-async-storage/async-storage';
import { requireOptionalNativeModule } from 'expo';
import type { NetInfoState } from '@react-native-community/netinfo';
import type { EventCreateRequest } from '@/services/eventsApi';
import type { EventSendFailure } from '@/utils/eventErrors';

/**
 * Lot E6 (plan 14/10, §6.3) puis D-HL-16 (JP 07/12, chantier « hors-ligne total », lot OFF-2, contrat
 * 07_12_2026/04 §5.2) — ce qui reste de l'ANCIENNE FILE des déclarations d'action.
 *
 * <p>Les déclarations, programmations et gestes sur un évènement passent désormais par le magasin local
 * `events.local` et la file générique du socle (`services/offline/eventsLocal`, `services/offline/events`). Ce module
 * ne garde que :
 * <ul>
 *   <li>{@link newEventClientId} et {@link isOnline}, inchangés (importés par l'Étude, les Documents, le réseau,
 *       `AuthContext`) ;</li>
 *   <li>la LECTURE de l'ancienne clé `shephr.eventQueue.v1` pour sa migration sans perte (§5.2), puis sa
 *       suppression — après écriture réussie du magasin seulement.</li>
 * </ul>
 *
 * <p>D-HL-41 (JP 08/12, lot OFF-6) : le classement propre à l'ancienne file (table du §3.3 du 14/10) est retiré —
 * plus aucun appelant, la file générique classe par `lotKit.classifyItemError`.
 */

const STORAGE_KEY = 'shephr.eventQueue.v1';

/** Surface utile du module natif d'`expo-crypto` (UUID v4 tiré du générateur du système). */
interface NativeCrypto {
  randomUUID(): string;
}

/**
 * Module natif d'`expo-crypto`, chargé SANS jamais lever : `null` dans un binaire construit avant
 * son ajout (dev build périmé, version du store pas encore republiée) et sur Expo web. Importer
 * `expo-crypto` directement appellerait `requireNativeModule` au chargement — et ce module est
 * importé par `AuthContext`, à la racine : c'est toute l'application qui planterait au démarrage.
 */
const nativeCrypto = requireOptionalNativeModule<NativeCrypto>('ExpoCrypto');

/** UUID v4 (RFC 4122 §4.4) à partir de 16 octets aléatoires. */
function uuidV4FromBytes(bytes: Uint8Array): string {
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variante RFC 4122
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * `clientId` d'une saisie (RG-EVT-07) : UUID v4, tiré UNE fois par formulaire et conservé à
 * travers les réessais — c'est lui qui rend le rejeu sans doublon.
 *
 * <p>Ne lève JAMAIS : il est tiré dans le `useState` du formulaire, un échec ferait tomber
 * l'écran de saisie. Par ordre de préférence : `crypto.randomUUID` (web en contexte sûr), le
 * module natif, `crypto.getRandomValues` (disponible même sur Expo web servi en HTTP depuis une IP
 * du réseau local, où `randomUUID` n'existe pas), et en dernier recours `Math.random`. Ce dernier
 * n'est pas cryptographique, mais l'idempotence n'en demande pas tant : la clé n'a qu'à ne pas
 * se répéter parmi les saisies d'un même auteur (le serveur la porte PAR AUTEUR).
 */
export function newEventClientId(): string {
  const webCrypto = (globalThis as { crypto?: Crypto }).crypto;
  try {
    if (typeof webCrypto?.randomUUID === 'function') return webCrypto.randomUUID();
  } catch {
    // Contexte non sûr ou implémentation partielle : on passe au suivant.
  }
  try {
    if (nativeCrypto) return nativeCrypto.randomUUID();
  } catch {
    // Module présent mais défaillant : on passe au suivant.
  }
  const bytes = new Uint8Array(16);
  try {
    if (typeof webCrypto?.getRandomValues === 'function') {
      webCrypto.getRandomValues(bytes);
      return uuidV4FromBytes(bytes);
    }
  } catch {
    // Idem : dernier recours ci-dessous.
  }
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return uuidV4FromBytes(bytes);
}

/** Une déclaration en attente. Le corps est rejoué TEL QUEL (même `clientId`). */
export interface QueuedEvent {
  request: EventCreateRequest;
  /** Horodatage ISO de la saisie. */
  queuedAt: string;
  /**
   * Instantanés d'affichage pris à la saisie : la ligne « en attente » doit se lire hors ligne,
   * même si le catalogue des types change entre-temps.
   */
  typeName: string;
  typeNameEn: string | null;
  scopeName: string | null;
  /**
   * D-EVT-15 (JP 14/10) : le type était-il évangélique à la saisie ? Seul ce cas montre
   * conversions / restaurations / baptêmes sur la ligne « en attente ». ABSENT sur un élément mis
   * en file avant D-EVT-15 : le type n'est alors pas connu pour évangélique, ces compteurs ne
   * sont pas affichés (le serveur, lui, tranche à l'envoi — voir `migrateLegacyCounters`).
   */
  evangelism?: boolean;
  /**
   * Dernier échec À REJOUER (envoi direct ou vidage), absent tant qu'aucun envoi n'a été tenté
   * ou si le dernier a manqué faute de réseau. Il dit à « Mes actions » POURQUOI l'élément attend
   * encore — une session expirée (401) demande une reconnexion, pas de la patience.
   */
  lastFailure?: EventSendFailure;
}

/** Une déclaration que le serveur a refusée pour de bon — gardée pour être lue, puis retirée. */
export interface RejectedEvent extends QueuedEvent {
  rejectedAt: string;
  failure: EventSendFailure;
}

interface StoredQueue {
  ownerId: string;
  pending: QueuedEvent[];
  rejected: RejectedEvent[];
}

/**
 * D-EVT-15 (JP 14/10) : « âmes gagnées » (`soulsWon`) est devenu `conversions`. Une déclaration
 * saisie avant la mise à jour et restée en file porte encore `soulsWon`, que le serveur IGNORERAIT
 * désormais (champ inconnu) : la saisie serait perdue sans un mot. Elle est donc migrée à la
 * lecture (`soulsWon` → `conversions`, sans écraser un `conversions` déjà présent), avant tout
 * envoi. Rejouer le même `clientId` avec ce corps migré reste idempotent (RG-EVT-07) : si la
 * création avait déjà abouti, le serveur renvoie l'existant, dont la colonne a été renommée sans
 * perte. Les refusées sont migrées aussi : la file stockée ne garde ainsi aucune trace de `soulsWon`.
 *
 * <p>L'ancien formulaire proposait « âmes gagnées » pour TOUS les types : un élément hérité peut
 * donc porter `conversions` sur un type non évangélique. Le chiffre est tout de même reporté dans
 * le corps, sans tri ici — la file ne connaît pas le type : c'est le serveur qui tranche à l'envoi
 * (gardé pour un type évangélique, ignoré et stocké null sinon, D-EVT-15). L'élément hérité n'a
 * pas d'instantané `evangelism` : la ligne « en attente » ne montre donc pas ces compteurs.
 *
 * @returns l'élément tel quel s'il n'y avait rien à migrer (même référence).
 */
function migrateLegacyCounters<T extends QueuedEvent>(item: T): T {
  const legacy = item.request as EventCreateRequest & { soulsWon?: unknown };
  if (!('soulsWon' in legacy)) return item;
  const { soulsWon, ...request } = legacy;
  const carried = request.conversions == null && typeof soulsWon === 'number' ? { conversions: soulsWon } : {};
  return { ...item, request: { ...request, ...carried } };
}

/**
 * §5.2 — lit l'ancienne file SANS la modifier ; null si absente ou illisible. `soulsWon` est migré (D-EVT-15) sur les
 * éléments en attente comme sur les refusés.
 */
export async function readLegacyEventQueue(): Promise<{
  ownerId: string;
  pending: QueuedEvent[];
  rejected: RejectedEvent[];
} | null> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.ownerId === 'string' && Array.isArray(parsed.pending) && Array.isArray(parsed.rejected)) {
      const queue = parsed as StoredQueue;
      return {
        ownerId: queue.ownerId,
        pending: queue.pending.filter((p) => p && p.request).map(migrateLegacyCounters),
        rejected: queue.rejected.filter((r) => r && r.request).map(migrateLegacyCounters),
      };
    }
  } catch {
    // Illisible (format changé, stockage corrompu) : traité comme absent.
  }
  return null;
}

/** §5.2 — supprime l'ancienne clé (après migration réussie, ou file d'un autre compte : E2). Ne lève jamais. */
export async function removeLegacyEventQueue(): Promise<void> {
  try {
    await AsyncStorage.removeItem(STORAGE_KEY);
  } catch {
    // Retentée à la prochaine prise de possession.
  }
}

/**
 * Réseau utilisable ? `null` (« pas encore déterminé ») vaut OUI : dans le doute on tente
 * l'envoi, que la file rattrape s'il échoue — l'inverse retarderait une déclaration pour rien.
 */
export function isOnline(state: Pick<NetInfoState, 'isConnected' | 'isInternetReachable'>): boolean {
  return state.isConnected !== false && state.isInternetReachable !== false;
}
