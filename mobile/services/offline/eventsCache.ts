import { cacheKey } from '@/services/offline/lotKit';
import type { EventListParams } from '@/services/eventsApi';

/**
 * D-HL-15 (JP 07/12, lot OFF-2, contrat 07_12_2026/04 §5.1) — NOMS des ressources de cache du module Évènements
 * (`ownedStore`, rangées par compte). Lues par les écrans via `useOfflineResource` (local d'abord, RG-HL-40), écrites
 * par eux, par la tâche `events.pack` et par les échos de la file.
 */

/** `GET /events/types` — 12 h (revalidation au focus, au plus une par minute). */
export const EVENTS_TYPES = 'events.types';
/** `GET /events/me/scopes` — idem. */
export const EVENTS_SCOPES = 'events.scopes';
export const CATALOG_REVALIDATE_MS = 60_000;

/** Fraîcheurs (`maxAgeMs`). */
export const LIST_MAX_AGE_MS = 10 * 60_000;
export const DETAIL_MAX_AGE_MS = 10 * 60_000;
export const MEMBER_STATS_MAX_AGE_MS = 30 * 60_000;

/** Index LRU des listes d'agenda (1re page d'un bloc) et des détails. */
export const EVENTS_LISTS_INDEX = 'events.lists';
export const EVENTS_LISTS_MAX = 12;
export const EVENTS_DETAILS_INDEX = 'events.details';
export const EVENTS_DETAILS_MAX = 60;

/** `GET /events/me?month=` (page 0) — mois local `yyyy-MM`. */
export const mineResource = (month: string): string => `events.mine.${month}`;

/** `GET /events/stats` de l'année locale (compteurs de la vue du membre). */
export const memberStatsResource = (year: string): string => `events.memberstats.${year}`;

/** `GET /events?…` (page 0, taille 20) d'un bloc d'agenda. */
export const listResource = (params: EventListParams): string => cacheKey('events.list', params);

const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,49}$/;

/** `GET /events/{id}` — null si l'id ne peut pas nommer une ressource (jamais le cas d'un UUID du serveur). */
export function eventDetailResource(id: string | null | undefined): string | null {
  const lower = (id ?? '').toLowerCase();
  return SAFE_ID.test(lower) ? `events.detail.${lower}` : null;
}
