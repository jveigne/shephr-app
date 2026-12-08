import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useAuth } from '@/contexts/AuthContext';
import { readOwned, removeOwned, subscribeOwned, writeOwned } from '@/services/offline/ownedStore';
import {
  getNetworkSnapshot,
  isTransportFailure,
  READ_TIMEOUT_MS,
  reportTransport,
} from '@/services/offline/network';

/**
 * D-HL-11 (JP 07/12, lot OFF-0) — primitive « LOCAL D'ABORD PUIS REVALIDATION » (contrat 07_12_2026/02 §3.4,
 * RG-HL-30 : aucun écran n'attend le réseau pour s'afficher).
 *
 * <p>La donnée gardée sur le téléphone s'affiche tout de suite ; la revalidation part en arrière-plan, avec un délai
 * court (8 s par défaut). Migrer un écran = remplacer son appel direct par ce hook, sans toucher au rendu. Motif du
 * projet (`useState` + `useFocusEffect`) : PAS de react-query sur le mobile.
 *
 * <p>Issue d'une revalidation :
 * <ul>
 *   <li>succès → écrite (`writeOwned`), affichée, `reportTransport(true)` ;</li>
 *   <li>échec de transport → `reportTransport(false)`, la donnée reste ;</li>
 *   <li>5xx, 401, 429 → la donnée reste (un 401 ne déconnecte PAS d'ici : c'est `AuthContext` qui gère la
 *       session, CLAUDE.md point 5) ;</li>
 *   <li>403 de DROIT ({@link isRightRefusal}) → donnée retirée, `refused = true` (l'écran affiche son verrou) ;</li>
 *   <li>404 → donnée retirée.</li>
 * </ul>
 */

export interface OfflineResourceOptions {
  /** Défaut true ; false = ni lecture réseau ni lecture locale. */
  enabled?: boolean;
  /** Défaut 10 min : au-delà, revalidation au montage / focus. */
  maxAgeMs?: number;
  /** Défaut READ_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Défaut true (useFocusEffect). */
  revalidateOnFocus?: boolean;
}

export interface OfflineResourceState<T> {
  data: T | null;
  /** Date de la donnée affichée (pour « données du {date} »). */
  savedAt: string | null;
  /**
   * Vrai SEULEMENT si `data === null` et qu'une lecture est en cours (la relecture locale du tout premier rendu,
   * puis la requête) : un écran n'affiche d'indicateur plein écran que dans ce cas (RG-HL-30).
   */
  loading: boolean;
  /** Revalidation en arrière-plan. */
  refreshing: boolean;
  /** Dernier échec (transport, 5xx, 401…) — n'efface jamais `data`. */
  error: unknown | null;
  /** 403 de DROIT reçu : data retirée, l'écran affiche son verrou. */
  refused: boolean;
  /** Force une revalidation. */
  refresh: () => Promise<void>;
}

const DEFAULT_MAX_AGE_MS = 10 * 60_000;

/** 403 MODULE_ACCESS_DENIED (tout moduleCode : STUDY, ETUDE_SUIVI, HIERARCHIE_SUIVI…). */
export function isRightRefusal(e: unknown): boolean {
  const res = (e as { response?: { status?: number; data?: { error?: unknown } } } | null)?.response;
  return res?.status === 403 && res.data?.error === 'MODULE_ACCESS_DENIED';
}

function statusOf(e: unknown): number | null {
  const s = (e as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof s === 'number' ? s : null;
}

/** Une seule requête en vol par (compte, ressource), partagée par tous les écrans qui la lisent. */
const inFlight = new Map<string, Promise<void>>();

interface Shown<T> {
  /** Lien `{ownerId}/{resource}` de la donnée : un état d'un autre lien se lit vide. */
  key: string | null;
  data: T | null;
  savedAt: string | null;
}

interface Outcome {
  key: string | null;
  error: unknown | null;
  refused: boolean;
}

export function useOfflineResource<T>(
  resource: string,
  fetcher: (opts: { timeout: number }) => Promise<T>,
  options?: OfflineResourceOptions,
): OfflineResourceState<T> {
  const { me } = useAuth();
  const ownerId = me?.id ?? null;
  const enabled = options?.enabled ?? true;
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const timeoutMs = options?.timeoutMs ?? READ_TIMEOUT_MS;
  const revalidateOnFocus = options?.revalidateOnFocus ?? true;
  const binding = enabled && ownerId ? `${ownerId}/${resource}` : null;

  // États rangés sous leur lien : au changement de compte ou de ressource, rien de l'ancien ne s'affiche, sans
  // remise à zéro synchrone dans un effet.
  const [shown, setShown] = useState<Shown<T>>({ key: null, data: null, savedAt: null });
  const [outcome, setOutcome] = useState<Outcome>({ key: null, error: null, refused: false });
  const [fetchingKey, setFetchingKey] = useState<string | null>(null);

  // La dernière fonction reçue, sans relancer les effets à chaque rendu (elle change d'identité à chaque fois).
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  }, [fetcher]);

  /** Lien courant : une réponse d'un ancien lien est ignorée. */
  const bindingRef = useRef<string | null>(binding);
  useEffect(() => {
    bindingRef.current = binding;
  }, [binding]);

  // Relecture locale à chaque changement de lien, puis à chaque écriture de la ressource par ailleurs (un autre
  // écran, l'orchestrateur).
  useEffect(() => {
    if (!binding || !ownerId) return;
    let active = true;
    const readLocal = async () => {
      const env = await readOwned<T>(ownerId, resource);
      if (!active) return;
      setShown({ key: binding, data: env?.value ?? null, savedAt: env?.savedAt ?? null });
    };
    void readLocal();
    const unsubscribe = subscribeOwned((o, r) => {
      if (o === ownerId && r === resource) void readLocal();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [binding, ownerId, resource]);

  const revalidate = useCallback(async () => {
    if (!binding || !ownerId) return;
    const key = binding;
    const existing = inFlight.get(key);
    if (existing) {
      setFetchingKey(key);
      try {
        await existing;
      } finally {
        setFetchingKey((k) => (k === key ? null : k));
      }
      return;
    }
    const run = (async () => {
      try {
        const value = await fetcherRef.current({ timeout: timeoutMs });
        reportTransport(true);
        // L'écriture prévient les écrans abonnés (dont celui-ci) : ils relisent la nouvelle enveloppe.
        await writeOwned(ownerId, resource, value);
        if (bindingRef.current === key) setOutcome({ key, error: null, refused: false });
      } catch (e) {
        reportTransport(!isTransportFailure(e));
        const refusal = isRightRefusal(e);
        if (refusal || statusOf(e) === 404) await removeOwned(ownerId, resource);
        if (bindingRef.current === key) setOutcome({ key, error: e, refused: refusal });
      }
    })();
    inFlight.set(key, run);
    setFetchingKey(key);
    try {
      await run;
    } finally {
      if (inFlight.get(key) === run) inFlight.delete(key);
      setFetchingKey((k) => (k === key ? null : k));
    }
  }, [binding, ownerId, resource, timeoutMs]);

  // Revalidation au focus (et donc au montage) : seulement si NetInfo dit « en ligne », et si la donnée manque, est
  // trop vieille, ou si l'écran le demande à chaque focus.
  useFocusEffect(
    useCallback(() => {
      if (!binding) return;
      if (!getNetworkSnapshot().netOnline) return;
      let active = true;
      void (async () => {
        if (!ownerId) return;
        const env = await readOwned<T>(ownerId, resource);
        if (!active) return;
        const age = env ? Date.now() - Date.parse(env.savedAt) : Infinity;
        if (revalidateOnFocus || !env || !(age < maxAgeMs)) void revalidate();
      })();
      return () => {
        active = false;
      };
    }, [binding, ownerId, resource, revalidateOnFocus, maxAgeMs, revalidate]),
  );

  const refresh = useCallback(async () => {
    await revalidate();
  }, [revalidate]);

  const mine = binding !== null && shown.key === binding;
  const data = mine ? shown.data : null;
  const fetching = binding !== null && fetchingKey === binding;
  const result = binding !== null && outcome.key === binding ? outcome : null;
  return {
    data,
    savedAt: mine ? shown.savedAt : null,
    // Relecture locale pas encore faite (`!mine`) ou requête en vol, et rien à montrer.
    loading: binding !== null && data === null && (!mine || fetching),
    refreshing: fetching,
    error: result?.error ?? null,
    refused: result?.refused ?? false,
    refresh,
  };
}
