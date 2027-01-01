import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiClient } from '@/services/apiClient';

/**
 * JP 30/12 (contrat 30_12_2026/02 §5) — GIFT AID (Royaume-Uni) : accord fiscal du donateur, jamais un paiement. Le texte
 * légal vient du SERVEUR, versionné (D-RHO-06) : ne jamais le recopier dans les fichiers de langue. L'adresse reste en
 * mémoire de l'écran : ni stockage local, ni journal.
 */

/** Mirrors com.excellence.back.donation.giftaid.dto.GiftAidStatus.Text */
export interface GiftAidText {
  boost: string;
  statement: string;
  taxpayer: string;
  notes: string[];
}

export interface GiftAidLocalizedText {
  en: GiftAidText;
  fr: GiftAidText;
}

/** Mirrors com.excellence.back.donation.giftaid.dto.GiftAidDeclarationResponse — l'accord de l'appelant seulement. */
export interface GiftAidDeclaration {
  id: string;
  title: string | null;
  firstName: string;
  lastName: string;
  addressLine1: string;
  postcode: string;
  charityName: string;
  textVersion: string;
  acceptedAt: string;
}

/** Mirrors com.excellence.back.donation.giftaid.dto.GiftAidStatus */
export interface GiftAidStatus {
  active: boolean;
  countryId: string | null;
  charityName: string | null;
  textVersion: string | null;
  texts: { enduring: GiftAidLocalizedText; single: GiftAidLocalizedText } | null;
  /** Peut rester renseigné alors que `active` est faux : le retrait doit rester possible. */
  declaration: GiftAidDeclaration | null;
  exportCountries: { id: string; name: string; nameEn: string | null }[];
}

/** Coordonnées saisies ; le serveur met le code postal en forme et le contrôle. */
export interface GiftAidDonor {
  title: string;
  firstName: string;
  lastName: string;
  addressLine1: string;
  postcode: string;
}

/** Mirrors com.excellence.back.donation.giftaid.dto.GiftAidRequest */
export interface GiftAidRequest {
  accepted: boolean;
  textVersion: string;
  /** Organisme nommé dans le texte lu : s'il a changé depuis, le serveur répond GIFT_AID_TEXT_OUTDATED. */
  charityName: string;
  language: 'fr' | 'en';
  title: string | null;
  firstName: string;
  lastName: string;
  addressLine1: string;
  postcode: string;
}

/** Mirrors com.excellence.back.donation.giftaid.GiftAidMethod, sans SELF (réservé au compte). */
export type GuestGiftAidMethod = 'GUEST_ON_DEVICE' | 'PAPER_FORM';

/** Mirrors com.excellence.back.donation.giftaid.dto.GuestGiftAidRequest */
export interface GuestGiftAidRequest extends GiftAidRequest {
  method: GuestGiftAidMethod;
}

/** Mirrors com.excellence.back.donation.giftaid.dto.GuestGiftAidSummary — ni nom ni adresse. */
export interface GuestGiftAidSummary {
  accepted: boolean;
  method: GuestGiftAidMethod;
  acceptedAt: string;
  cancelledAt: string | null;
}

export const EMPTY_DONOR: GiftAidDonor = { title: '', firstName: '', lastName: '', addressLine1: '', postcode: '' };

/** Les quatre champs obligatoires sont remplis (la civilité est facultative). */
export function donorComplete(d: GiftAidDonor): boolean {
  return [d.firstName, d.lastName, d.addressLine1, d.postcode].every((v) => v.trim() !== '');
}

/** Le texte réellement affiché : sa version et l'organisme qu'il nomme. */
export type GiftAidReadText = Pick<GiftAidStatus, 'textVersion' | 'charityName'>;

export function giftAidRequest(donor: GiftAidDonor, read: GiftAidReadText, language: string): GiftAidRequest {
  return {
    accepted: true,
    textVersion: read.textVersion ?? '',
    charityName: read.charityName ?? '',
    language: language.toLowerCase().startsWith('en') ? 'en' : 'fr',
    title: donor.title.trim() || null,
    firstName: donor.firstName.trim(),
    lastName: donor.lastName.trim(),
    addressLine1: donor.addressLine1.trim(),
    postcode: donor.postcode.trim(),
  };
}

/** Sans `unitId` : l'assemblée du compte. Avec : trésorier affecté à cette assemblée (403 sinon). */
export async function getGiftAidStatus(unitId?: string): Promise<GiftAidStatus> {
  const { data } = await apiClient.get<GiftAidStatus>('/api/church/gift-aid', { params: { unitId } });
  return data;
}

/** Premier accord, ou nouveau nom / nouvelle adresse : le serveur clôt le précédent (RG-RHO-21). */
export async function acceptGiftAid(request: GiftAidRequest): Promise<GiftAidDeclaration> {
  const { data } = await apiClient.post<GiftAidDeclaration>('/api/church/gift-aid', request);
  return data;
}

export async function withdrawGiftAid(): Promise<void> {
  await apiClient.delete('/api/church/gift-aid');
}

/** À la demande de l'invité, trésorier affecté seulement. */
export async function withdrawGuestGiftAid(declarationId: string): Promise<void> {
  await apiClient.delete(`/api/church/declarations/${declarationId}/gift-aid`);
}

// ─── « Pas maintenant » : la fenêtre ne s'ouvre seule qu'une fois tous les 30 jours (RG-RHO-32) ──────────────────

const DISMISS_MS = 30 * 24 * 3600 * 1000;
const dismissKey = (userId: string) => `shephr.giftAid.dismissed.${userId}`;

/** Stockage illisible → faux : la ligne Gift Aid de l'écran reste là, on n'insiste pas. */
export async function mayPromptGiftAid(userId: string, now = Date.now()): Promise<boolean> {
  try {
    const at = Number(await AsyncStorage.getItem(dismissKey(userId)));
    return !(at > 0 && now - at < DISMISS_MS);
  } catch {
    return false;
  }
}

export async function rememberGiftAidRefusal(userId: string, now = Date.now()): Promise<void> {
  await AsyncStorage.setItem(dismissKey(userId), String(now)).catch(() => undefined);
}
