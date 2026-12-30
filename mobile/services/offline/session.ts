import {
  claimOfflineOwner,
  forgetOfflineMemory,
  hasPendingWritesOnPhone,
  purgeOfflineCaches,
  purgeOwnerCompletely,
  readOwned,
} from '@/services/offline/ownedStore';
import { claimOutbox, getOutboxSnapshot, releaseOutbox, type OutboxItem } from '@/services/offline/outbox';
import { bindSyncSession, runSync, unbindSyncSession } from '@/services/offline/orchestrator';

/**
 * D-HL-11 / D-HL-12 (JP 07/12, lot OFF-0) — BRANCHEMENTS du socle hors ligne sur la session (contrat 07_12_2026/02
 * §3.9). `AuthContext` n'appelle que ces fonctions (depuis OFF-2, D-HL-15 : plus de `claimEventQueue` /
 * `releaseEventQueue`, l'ancienne file est migrée par le crochet du lot) ; la restauration de session du lot E6 n'est
 * pas touchée (CLAUDE.md point 5).
 *
 * <p>RG-HL-31 : la déconnexion purge les CACHES et garde les ÉCRITURES (file, copies et séances locales) pour le même
 * compte ; la prise de possession par un AUTRE compte purge les caches et GARDE elle aussi les écritures (JP 29/12,
 * contrat 29_12_2026/02 §10.3) : elles partiront à la prochaine connexion de leur auteur, sous son jeton.
 *
 * <p>POINT D'ENREGISTREMENT des modules : {@link registerOfflineAccountHooks}. OFF-1 y branche `loadStudyLocal` et
 * `migrateStudyDrafts` (appelés à chaque prise de possession, après la file) et l'oubli de ses mémoires liées au compte
 * (appelé par {@link releaseOffline}).
 */

export interface OfflineAccountHooks {
  /** Après `claimOfflineOwner` et `claimOutbox`, avant la liaison de l'orchestrateur. Ne doit pas lever. */
  claim?(ownerId: string, token: string): Promise<void>;
  /** Synchrone, au changement de session : oublier les mémoires liées au compte. */
  release?(): void;
}

const hooks: OfflineAccountHooks[] = [];

export function registerOfflineAccountHooks(h: OfflineAccountHooks): void {
  hooks.push(h);
}

let generation = 0;
let claims: Promise<void> = Promise.resolve();

/**
 * Effet de `AuthContext` sur (userId, token) : `claimOfflineOwner` → `claimOutbox` → crochets des modules →
 * liaison de l'orchestrateur. Les prises de possession s'enchaînent ; une libération entre-temps arrête la suivante.
 */
export function claimOffline(userId: string, token: string): Promise<void> {
  const myGen = generation;
  claims = claims.then(async () => {
    if (generation !== myGen) return;
    await claimOfflineOwner(userId);
    if (generation !== myGen) return;
    await claimOutbox(userId, token);
    for (const h of hooks) {
      if (generation !== myGen) return;
      try {
        await h.claim?.(userId, token);
      } catch {
        // Un module en échec ne doit empêcher ni la file ni les autres modules.
      }
    }
    if (generation !== myGen) return;
    await bindSyncSession(userId, token);
  });
  claims = claims.catch(() => undefined);
  return claims;
}

/**
 * Synchrone : appelé AVANT de poser un nouveau jeton (`applySession`) et à la déconnexion, à côté de
 * `releaseEventQueue`. Plus rien ne part sous l'identité qui s'en va.
 */
export function releaseOffline(): void {
  generation += 1;
  releaseOutbox();
  unbindSyncSession();
  hooks.forEach((h) => {
    try {
      h.release?.();
    } catch {
      // idem
    }
  });
  forgetOfflineMemory();
}

/** Déconnexion volontaire : les caches du compte sont supprimés, ses écritures gardées (D-HL-12). */
export async function purgeOfflineOnLogout(userId: string): Promise<void> {
  try {
    await purgeOfflineCaches(userId);
  } catch {
    // Jamais bloquant pour la déconnexion.
  }
}

/** JP 29/12 (§10.3) — « Supprimer mon compte » : après la déconnexion, tout ce que ce compte a laissé est effacé. */
export async function purgeOfflineAccount(userId: string): Promise<void> {
  releaseOffline();
  await purgeOwnerCompletely(userId);
}

/** JP 29/12 (§10.3) — écran de connexion : des saisies attendent-elles sur ce téléphone ? (existence seulement) */
export function pendingWritesOnPhone(): Promise<boolean> {
  return hasPendingWritesOnPhone(null);
}

/**
 * Nombre d'écritures en attente, pour l'avertissement de déconnexion. D-HL-15 (JP 07/12, avenant A1, contrat
 * 07_12_2026/04 §2.5) : la file générique seule (les anciennes files migrent dans la file en OFF-2 / OFF-5).
 */
export async function pendingWritesCount(userId: string): Promise<number> {
  const snap = getOutboxSnapshot();
  if (snap.ownerId === userId) return snap.pending.length;
  const env = await readOwned<{ pending?: OutboxItem[] }>(userId, 'outbox');
  return Array.isArray(env?.value?.pending) ? env.value.pending.length : 0;
}

/** Appelé par `applySession` après la pose du jeton et du profil : passage forcé (connexion). */
export function notifyLogin(): void {
  void runSync('login');
}
