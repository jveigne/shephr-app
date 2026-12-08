import type { AxiosRequestConfig } from 'axios';
import { apiClient } from '@/services/apiClient';

// Lectures scopées de la structure org (Lot 3.2 backend) — utilisées pour libeller
// le périmètre Goals d'un leader (noms de zone / pays). Listes filtrées au périmètre
// visible de l'utilisateur par le backend.

export interface ZoneSummary {
  id: string;
  countryId: string;
  countryName: string;
  name: string;
}

export interface CountrySummary {
  id: string;
  code: string;
  name: string;
}

export interface LocalitySummary {
  id: string;
  zoneId: string | null;
  name: string;
}

export async function listZones(config?: AxiosRequestConfig): Promise<ZoneSummary[]> {
  // D-HL-37 (JP 08/12) : `config` facultatif (délai / jeton épinglé des lectures de pilotage hors ligne).
  const { data } = await apiClient.get<ZoneSummary[]>('/api/church/admin/zones', config);
  return data;
}

export async function listLocalities(config?: AxiosRequestConfig): Promise<LocalitySummary[]> {
  const { data } = await apiClient.get<LocalitySummary[]>('/api/church/admin/localities', config);
  return data;
}

export async function listCountries(config?: AxiosRequestConfig): Promise<CountrySummary[]> {
  const { data } = await apiClient.get<CountrySummary[]>('/api/church/admin/countries', config);
  return data;
}
