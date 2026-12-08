import { useCallback } from 'react';
import {
  getMyEventScopes,
  listEventTypes,
  type EventScopesResponse,
  type EventTypeDto,
} from '@/services/eventsApi';
import { useLanguage } from '@/contexts/LanguageContext';
import { useNetworkStatus } from '@/services/offline/network';
import { useOfflineResource } from '@/services/offline/useOfflineResource';
import { CATALOG_REVALIDATE_MS, EVENTS_SCOPES, EVENTS_TYPES } from '@/services/offline/eventsCache';

/**
 * Lot E6 (plan 14/10, §6.3) — CATALOGUE DE SAISIE D'UNE ACTION : types (`GET /types`) et nœuds de déclaration
 * (`GET /me/scopes`). RG-ACT-08 : la saisie fonctionne SANS RÉSEAU — les nœuds sont gardés au même titre que les
 * types (sans eux, le formulaire ne saurait ni dire « Cette action sera enregistrée pour … », ni proposer le
 * sélecteur), et les types ENTIERS, drapeau `evangelism` compris (D-EVT-15 : c'est lui qui décide, hors ligne,
 * d'afficher conversions / restaurations / baptêmes).
 *
 * <p>D-HL-15 (JP 07/12, lot OFF-2, contrat 07_12_2026/04 §5.1) : réécrit sur le socle hors ligne — ressources
 * `events.types` / `events.scopes` de l'`ownedStore` (rangées PAR COMPTE : aucun compte ne voit les types ni les
 * assemblées d'un autre), lues d'abord sur le téléphone puis revalidées au focus au plus une fois par minute ; la
 * tâche `events.pack` les rafraîchit en arrière-plan (préchargement, ex-`EventQueueSync`). Mêmes exports, même forme
 * de retour ; `claimEventCatalog` / `prefetchEventCatalog` disparaissent (les anciennes clés AsyncStorage sont reprises
 * puis supprimées à la prise de possession, `services/offline/events`).
 */

export interface EventCatalog {
  /** Types ACTIFS du ministère, dans l'ordre du catalogue. `[]` aussi tant que rien n'est chargé. */
  types: EventTypeDto[];
  /** null tant qu'aucune réponse (même de cache) n'est disponible. */
  scopes: EventScopesResponse | null;
  /** Vrai tant qu'aucune donnée (même de cache) n'est disponible. */
  loading: boolean;
  /** Le dernier appel a échoué ET aucun cache n'a pris le relais. */
  error: boolean;
  /** Vrai si l'on affiche un cache faute d'avoir pu joindre le serveur (ou hors ligne). */
  stale: boolean;
  /** Libellé d'un type dans la langue courante (RG-EVT-01 : `nameEn` null → `name`). */
  typeLabel: (type: Pick<EventTypeDto, 'name' | 'nameEn'>) => string;
  reload: () => Promise<void>;
}

const OPTIONS = { maxAgeMs: CATALOG_REVALIDATE_MS, revalidateOnFocus: false } as const;

/**
 * @param userId compte connecté (`me.id`) ; null = module absent (RG-06) : aucune lecture, ni réseau ni locale.
 */
export function useEventCatalog(userId: string | null | undefined): EventCatalog {
  const isEnglish = useIsEnglish();
  const enabled = !!userId;
  const network = useNetworkStatus();
  const types = useOfflineResource<EventTypeDto[]>(
    EVENTS_TYPES,
    ({ timeout }) => listEventTypesWithTimeout(timeout),
    { ...OPTIONS, enabled },
  );
  const scopes = useOfflineResource<EventScopesResponse>(
    EVENTS_SCOPES,
    ({ timeout }) => getMyEventScopesWithTimeout(timeout),
    { ...OPTIONS, enabled },
  );

  const complete = types.data !== null && scopes.data !== null;
  const failed = !!types.error || !!scopes.error;
  const { refresh: refreshTypes } = types;
  const { refresh: refreshScopes } = scopes;

  const typeLabel = useCallback(
    (type: Pick<EventTypeDto, 'name' | 'nameEn'>) => (isEnglish && type.nameEn) || type.name,
    [isEnglish],
  );
  const reload = useCallback(async () => {
    await Promise.all([refreshTypes(), refreshScopes()]);
  }, [refreshTypes, refreshScopes]);

  return {
    types: types.data ?? [],
    scopes: scopes.data,
    loading: enabled && !complete && (types.loading || scopes.loading),
    // Une coupure réseau ne vide pas l'écran : on ne signale l'erreur que s'il manque quelque chose.
    error: enabled && !complete && !(types.loading || scopes.loading) && (failed || !network.online),
    stale: complete && (failed || !network.online),
    typeLabel,
    reload,
  };
}

function listEventTypesWithTimeout(timeout: number): Promise<EventTypeDto[]> {
  return listEventTypes({ timeout });
}

function getMyEventScopesWithTimeout(timeout: number): Promise<EventScopesResponse> {
  return getMyEventScopes({ timeout });
}

/** Langue d'affichage courante — `language` du contexte, seule source de vérité (cf. LanguageContext). */
function useIsEnglish(): boolean {
  const { language } = useLanguage();
  return (language ?? '').toLowerCase().startsWith('en');
}
