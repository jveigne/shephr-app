import { apiClient } from './apiClient';

/** Mode de remise d'un don déjà fait (30/12, D-RHO-01) — information, jamais un encaissement. */
export type PaymentMethod = 'CASH' | 'CHEQUE' | 'BANK_TRANSFER';

export interface DonationResponse {
  id: string;
  /** `null` pour le don d'un invité (personne sans compte). */
  userId: string | null;
  /** Nom du membre, ou de l'invité si `guest`. */
  userFullName: string;
  unitId: string | null;
  unitName: string | null;
  amount: number;
  currency: string;
  category: string;
  donationDate: string;
  note: string | null;
  /** Absent / `null` = non précisé (ancien serveur, ancienne app). */
  paymentMethod?: PaymentMethod | null;
  /** Don enregistré par le trésorier pour une personne sans compte. */
  guest?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PageResponse<T> {
  content: T[];
  totalElements: number;
  totalPages: number;
  number: number;
  size: number;
  first: boolean;
  last: boolean;
}

export interface ListDonationsParams {
  from?: string;
  to?: string;
  category?: string;
  unitId?: string;
  userId?: string;
  // Lot 6.2 — filtres avancés (résolus côté serveur)
  localityId?: string;
  unitType?: 'CENTER' | 'ASSEMBLY';
  minAmount?: number;
  maxAmount?: number;
  search?: string;
  page?: number;
  size?: number;
}

export async function listDonations(params: ListDonationsParams = {}) {
  const { data } = await apiClient.get<PageResponse<DonationResponse>>(
    '/api/church/donations',
    { params },
  );
  return data;
}

export async function getDonation(id: string) {
  const { data } = await apiClient.get<DonationResponse>(`/api/church/donations/${id}`);
  return data;
}
