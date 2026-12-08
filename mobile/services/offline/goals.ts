// Lot OFF-4 (Objectifs) — fichier d'enregistrement du lot (contrat 07_12_2026/04 §2.6), importé une fois par
// `components/OfflineSync.tsx`. Propriété d'OFF-4.
import {
  addProgress,
  deleteProgress,
  fetchMyMemberPledges,
  getActiveGoal,
  getMyMemberProgress,
  saveMemberPledge,
  submitMyMemberPledges,
  updateProgress,
  type ActiveGoal,
  type MyProgressResponse,
  type PledgeResponse,
  type ProgressResponse,
} from '@/services/goalsApi';
import { hasGoalsAccess, hasMemberGoals } from '@/services/authApi';
import { registerDownloadTask } from '@/services/offline/orchestrator';
import { registerOfflineAccountHooks } from '@/services/offline/session';
import {
  getOutboxSnapshot,
  registerOutboxHandler,
  type OutboxHandler,
  type OutboxItem,
  type OutboxKind,
  type OutboxOutcome,
  type SendFailure,
} from '@/services/offline/outbox';
import { listOwnedResources, readOwned, removeOwned, writeOwned } from '@/services/offline/ownedStore';
import {
  classifyItemError,
  DEPENDENCY_REJECTED,
  offlineAccount,
  pinned,
  registerFailureNamespace,
  WAITING_DEPENDENCY,
} from '@/services/offline/lotKit';
import {
  findLocalGoalsObject,
  GOALS_ACTIVE_MAX_AGE_MS,
  GOALS_ACTIVE_RESOURCE,
  goalsLocal,
  goalsPledgesResource,
  goalsProgressResource,
  reconcileGoalsLocal,
  releaseGoalsLocal,
  type GoalsLocal,
  type LocalPledge,
  type LocalProgress,
  type LocalSubmit,
} from '@/services/offline/goalsLocal';

/**
 * D-HL-16 / D-HL-23 / D-HL-24 (JP 07/12, chantier « hors-ligne total », lot OFF-4, contrat 07_12_2026/04 §7) —
 * OBJECTIFS PERSONNELS hors ligne : gestionnaire de file (`goals.pledge` 300, `goals.progress` 310, `goals.submit`
 * 320 — un élément par envoi, jeton épinglé), tâche de téléchargement `goals.mine`, crochets de compte et espaces de
 * traduction des refus.
 *
 * <p>Codes valant SUCCÈS (traités avant le classement standard D-HL-17) : `PLEDGE_LOCKED` d'un engagement dont la
 * cible du serveur est déjà celle envoyée ; `DELETE` d'avancement → 404 ; soumission → `ALREADY_SUBMITTED` (G4) ; ajout
 * d'avancement rejoué → 200 du serveur (D-HL-23, G1).
 *
 * <p>⚠ D-HL-24 : seules les écritures PERSONNELLES passent ici. Déverrouiller un membre et les relances (individuelles,
 * groupées) restent EN LIGNE (anti-spam 24 h, gouvernance) ; les agrégats du dirigeant relèvent d'OFF-6.
 */

// ─── Ressources de cache (contrat §7.3) ───────────────────────────────────────────────────────

// Noms et fraîcheurs : `goalsLocal.ts` (partagés avec `hooks/useGoalsData`).

const ORDER: Record<'goals.pledge' | 'goals.progress' | 'goals.submit', number> = {
  'goals.pledge': 300,
  'goals.progress': 310,
  'goals.submit': 320,
};

// Statut 200 (code posé par le téléphone, comme OFF-1 / OFF-3) : `status: null` se lirait « Pas de réseau » (revue 07/12).
const waiting: SendFailure = { status: 200, code: WAITING_DEPENDENCY, message: null };
const dependencyRejected: SendFailure = { status: 200, code: DEPENDENCY_REJECTED, message: null };

function statusOf(e: unknown): number | null {
  const s = (e as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof s === 'number' ? s : null;
}

function codeOf(e: unknown): string | null {
  const d = (e as { response?: { data?: { error?: unknown } } } | null)?.response?.data;
  return typeof d?.error === 'string' ? d.error : null;
}

// ─── Échos dans les caches (après succès, AVANT le retrait de l'objet local) ──────────────────

async function patchCache<T>(ownerId: string, resource: string, patch: (v: T) => T): Promise<void> {
  const env = await readOwned<T>(ownerId, resource);
  // Pas de cache : rien à corriger (il sera lu complet au prochain affichage ou téléchargement).
  if (!env) return;
  await writeOwned(ownerId, resource, patch(env.value));
}

async function categoryCodeOf(ownerId: string, categoryId: string): Promise<string> {
  const env = await readOwned<ActiveGoal>(ownerId, GOALS_ACTIVE_RESOURCE);
  return env?.value?.categories?.find((c) => c.id === categoryId)?.code ?? '';
}

async function echoPledge(ownerId: string, year: number, echo: PledgeResponse): Promise<void> {
  await patchCache<PledgeResponse[]>(ownerId, goalsPledgesResource(year), (list) => {
    const rest = list.filter((p) => p.id !== echo.id && p.categoryId !== echo.categoryId);
    return [...rest, echo];
  });
}

async function echoProgress(ownerId: string, local: LocalProgress, echo: ProgressResponse): Promise<void> {
  const categoryCode = await categoryCodeOf(ownerId, local.categoryId);
  await patchCache<MyProgressResponse[]>(ownerId, goalsProgressResource(local.year), (list) => {
    const previous = list.find((p) => p.id === echo.id);
    const row: MyProgressResponse = {
      ...echo,
      categoryId: previous?.categoryId ?? local.categoryId,
      categoryCode: previous?.categoryCode ?? categoryCode,
    };
    return previous ? list.map((p) => (p.id === echo.id ? row : p)) : [...list, row];
  });
}

/** Engagement du serveur de (année, catégorie) : cache d'abord, puis une lecture (jeton épinglé) s'il manque. */
async function serverPledgeId(
  ownerId: string,
  token: string,
  year: number,
  categoryId: string,
): Promise<string | null> {
  const env = await readOwned<PledgeResponse[]>(ownerId, goalsPledgesResource(year));
  const cached = env?.value?.find((p) => p.categoryId === categoryId);
  if (cached) return cached.id;
  const fresh = await fetchMyMemberPledges(year, pinned(token));
  await writeOwned(ownerId, goalsPledgesResource(year), fresh);
  return fresh.find((p) => p.categoryId === categoryId)?.id ?? null;
}

// ─── Fin d'un envoi accepté ───────────────────────────────────────────────────────────────────

/**
 * L'état envoyé (`sentChangedAt` du magasin) est accepté : l'objet est retiré s'il n'a pas changé pendant l'envoi,
 * sinon il garde `acceptedChangedAt` (et l'id du serveur pour un ajout) et repart au tour suivant (RG-HL-43).
 */
async function accept(clientId: string, sentChangedAt: string, progressId?: string): Promise<void> {
  await goalsLocal.update((local) => {
    const found = findLocalGoalsObject(local, clientId);
    if (!found) return local;
    if (found.value.changedAt === sentChangedAt) {
      const { [clientId]: _p, ...pledges } = local.pledges;
      const { [clientId]: _g, ...progress } = local.progress;
      const { [clientId]: _s, ...submits } = local.submits;
      return { pledges, progress, submits };
    }
    if (found.kind === 'goals.pledge') {
      return { ...local, pledges: { ...local.pledges, [clientId]: { ...found.value, acceptedChangedAt: sentChangedAt } } };
    }
    if (found.kind === 'goals.progress') {
      const v: LocalProgress = {
        ...found.value,
        acceptedChangedAt: sentChangedAt,
        progressId: progressId ?? found.value.progressId,
      };
      return { ...local, progress: { ...local.progress, [clientId]: v } };
    }
    return { ...local, submits: { ...local.submits, [clientId]: { ...found.value, acceptedChangedAt: sentChangedAt } } };
  });
}

const done = (clientId: string): OutboxOutcome => ({ clientId, outcome: 'done' });

// ─── Envois par genre (contrat §7.6) ──────────────────────────────────────────────────────────

async function sendPledge(ownerId: string, token: string, p: LocalPledge): Promise<OutboxOutcome> {
  const sentAt = p.changedAt;
  const body = {
    categoryId: p.categoryId,
    year: p.year,
    ...(p.targetAmount != null ? { targetAmount: p.targetAmount } : {}),
    ...(p.targetCount != null ? { targetCount: p.targetCount } : {}),
  };
  try {
    const echo = await saveMemberPledge(body, pinned(token));
    await echoPledge(ownerId, p.year, echo);
    await accept(p.clientId, sentAt);
    return done(p.clientId);
  } catch (e) {
    if (statusOf(e) === 422 && codeOf(e) === 'PLEDGE_LOCKED') {
      // Soumis entre-temps (autre appareil, ou envoi précédent dont la réponse s'est perdue) : même cible → succès.
      const fresh = await fetchMyMemberPledges(p.year, pinned(token));
      await writeOwned(ownerId, goalsPledgesResource(p.year), fresh);
      const server = fresh.find((x) => x.categoryId === p.categoryId);
      const same =
        !!server && (server.targetAmount ?? null) === p.targetAmount && (server.targetCount ?? null) === p.targetCount;
      if (same) {
        await accept(p.clientId, sentAt);
        return done(p.clientId);
      }
    }
    throw e;
  }
}

async function sendProgress(ownerId: string, token: string, p: LocalProgress): Promise<OutboxOutcome> {
  const sentAt = p.changedAt;
  const values = p.amount != null ? { amount: p.amount } : { count: p.count ?? undefined };
  const note = p.note ?? undefined;

  if (p.op === 'delete') {
    if (!p.progressId) return done(p.clientId);
    try {
      await deleteProgress(p.progressId, pinned(token));
    } catch (e) {
      if (statusOf(e) !== 404) throw e; // 404 : déjà supprimé → succès
    }
    await patchCache<MyProgressResponse[]>(ownerId, goalsProgressResource(p.year), (list) =>
      list.filter((x) => x.id !== p.progressId),
    );
    await accept(p.clientId, sentAt);
    return done(p.clientId);
  }

  // Correction (et ajout déjà accepté puis modifié pendant l'envoi : son id serveur est connu, PATCH).
  if (p.op === 'update' || (p.progressId && p.acceptedChangedAt !== null)) {
    if (!p.progressId) return done(p.clientId);
    const echo = await updateProgress(p.progressId, { ...values, note }, pinned(token)); // 404 → refus (classement)
    await echoProgress(ownerId, p, echo);
    await accept(p.clientId, sentAt);
    return done(p.clientId);
  }

  // Ajout (D-HL-23) : engagement du serveur, ou attente de l'engagement local de la catégorie.
  const local = goalsLocal.get().value;
  const snap = getOutboxSnapshot();
  // Le refus d'un engagement est posé sur l'objet local de façon asynchrone (réconciliation) : la file fait foi.
  const pendingPledge = Object.values(local.pledges).find(
    (lp) =>
      lp.year === p.year &&
      lp.categoryId === p.categoryId &&
      !lp.rejected &&
      !snap.rejected.some((r) => r.id === lp.clientId && Date.parse(r.rejectedAt) >= Date.parse(lp.changedAt)) &&
      lp.acceptedChangedAt !== lp.changedAt,
  );
  const cached = await readOwned<PledgeResponse[]>(ownerId, goalsPledgesResource(p.year));
  let pledgeId = cached?.value?.find((x) => x.categoryId === p.categoryId)?.id ?? null;
  if (!pledgeId) {
    // G2 : engagement local de la catégorie pas encore accepté → l'avancement attend (rang 300 avant 310).
    if (pendingPledge) return { clientId: p.clientId, outcome: 'retry', failure: waiting };
    pledgeId = await serverPledgeId(ownerId, token, p.year, p.categoryId);
    // G3 : engagement refusé (ou absent) et aucun engagement du serveur → refus de dépendance.
    if (!pledgeId) return { clientId: p.clientId, outcome: 'reject', failure: dependencyRejected };
  }
  const echo = await addProgress(
    pledgeId,
    { ...values, progressDate: p.progressDate, note, clientId: p.clientId },
    pinned(token),
  );
  await echoProgress(ownerId, p, echo);
  await accept(p.clientId, sentAt, echo.id);
  return done(p.clientId);
}

async function sendSubmit(ownerId: string, token: string, s: LocalSubmit): Promise<OutboxOutcome> {
  const sentAt = s.changedAt;
  // D-HL-23 : la soumission ATTEND les engagements et avancements de la même année encore en file.
  const local = goalsLocal.get().value;
  const blocking = getOutboxSnapshot().pending.some((i) => {
    if (i.kind !== 'goals.pledge' && i.kind !== 'goals.progress') return false;
    const o = local.pledges[i.clientId] ?? local.progress[i.clientId];
    return !!o && o.year === s.year;
  });
  if (blocking) return { clientId: s.clientId, outcome: 'retry', failure: waiting };
  let submittedAt: string | null = null;
  try {
    submittedAt = (await submitMyMemberPledges(s.year, pinned(token))).submittedAt;
  } catch (e) {
    if (!(statusOf(e) === 422 && codeOf(e) === 'ALREADY_SUBMITTED')) throw e; // G4 : déjà soumis → succès
  }
  await patchCache<PledgeResponse[]>(ownerId, goalsPledgesResource(s.year), (list) =>
    list.map((p) => (p.year === s.year ? { ...p, locked: true, lockedAt: p.lockedAt ?? submittedAt, editable: false } : p)),
  );
  await accept(s.clientId, sentAt);
  return done(s.clientId);
}

const goalsHandler: OutboxHandler = {
  kinds: ['goals.pledge', 'goals.progress', 'goals.submit'],
  order(kind: OutboxKind) {
    return ORDER[kind as keyof typeof ORDER] ?? 399;
  },
  maxBatch: 1,
  async send(items: OutboxItem[], token: string): Promise<OutboxOutcome[]> {
    const out: OutboxOutcome[] = [];
    for (const item of items) {
      // D-HL-30 (JP 07/12) : `ensureLoaded` retente une lecture du disque qui avait échoué (RG-HL-51).
      await goalsLocal.ensureLoaded(item.ownerId);
      const store = goalsLocal.get();
      if (store.ownerId !== item.ownerId) {
        // Magasin pas encore chargé pour ce compte : rien n'est perdu, nouvel essai.
        out.push({ clientId: item.clientId, outcome: 'retry', failure: waiting });
        continue;
      }
      const found = findLocalGoalsObject(store.value, item.clientId);
      if (!found) {
        out.push(done(item.clientId)); // objet disparu du magasin : rien à envoyer (RG-HL-43)
        continue;
      }
      try {
        if (found.kind === 'goals.pledge') out.push(await sendPledge(item.ownerId, token, found.value));
        else if (found.kind === 'goals.progress') out.push(await sendProgress(item.ownerId, token, found.value));
        else out.push(await sendSubmit(item.ownerId, token, found.value));
      } catch (e) {
        const { action, failure } = classifyItemError(e);
        if (action === 'throw') throw e;
        out.push({ clientId: item.clientId, outcome: action, failure });
      }
    }
    return out;
  },
};

registerOutboxHandler(goalsHandler);

// ─── Tâche de téléchargement `goals.mine` (contrat §7.3, ≤ 5 requêtes) ─────────────────────────

async function removeGoalsCaches(ownerId: string, keepActive: boolean): Promise<void> {
  const names = await listOwnedResources(ownerId);
  for (const n of names) {
    if (!n.startsWith('goals.') || n === 'goals.local') continue;
    if (keepActive && n === GOALS_ACTIVE_RESOURCE) continue;
    await removeOwned(ownerId, n);
  }
}

function isRightRefusal(e: unknown): boolean {
  return statusOf(e) === 403 && codeOf(e) === 'MODULE_ACCESS_DENIED';
}

/** Lit une ressource de l'année : 403 de droit ou refus métier (4xx) → ressource retirée, la tâche continue. */
async function fetchInto<T>(ownerId: string, resource: string, fetcher: () => Promise<T>): Promise<void> {
  try {
    await writeOwned(ownerId, resource, await fetcher());
  } catch (e) {
    const s = statusOf(e);
    // Pas de réponse, jeton refusé (401 / 403 sans code), 429, 5xx : la tâche lève (RG-HL-46).
    if (s === null || s === 401 || s === 429 || s >= 500 || (s === 403 && !codeOf(e))) throw e;
    await removeOwned(ownerId, resource);
  }
}

registerDownloadTask({
  id: 'goals.mine',
  minIntervalMs: GOALS_ACTIVE_MAX_AGE_MS,
  full: true,
  async run(ctx) {
    const account = await offlineAccount(ctx);
    // Contrat 04 §14.0 n°1 (revue 07/12, aligné sur OFF-3 / OFF-5) : profil ou modules pas encore connus (juste après
    // la connexion) → rien n'est retiré et la tâche LÈVE pour être retentée au passage suivant (15 s) ; réussir ici
    // la marquerait faite pour 6 h sans rien avoir téléchargé. L'avenant A2 empêche ce lever de passer pour une
    // coupure réseau.
    if (!account) throw new Error('OFFLINE_ACCOUNT_UNKNOWN');
    const { me, modules } = account;
    // RG-HL-46 : module absent (RG-06, D-FIX 1B) ou compte sans objectifs → caches retirés, tâche réussie.
    if (!modules.includes('GOALS') || (!hasMemberGoals(me) && !hasGoalsAccess(me))) {
      await removeGoalsCaches(ctx.ownerId, false);
      return;
    }
    const cfg = pinned(ctx.token);
    let goal: ActiveGoal;
    try {
      goal = await getActiveGoal(cfg);
    } catch (e) {
      if (statusOf(e) === 404 || isRightRefusal(e)) {
        await removeGoalsCaches(ctx.ownerId, false); // aucun But quinquennal actif (NO_GOAL) ou module refusé
        return;
      }
      throw e;
    }
    await writeOwned(ctx.ownerId, GOALS_ACTIVE_RESOURCE, goal);
    // Sans assemblée de rattachement, aucun objectif personnel (RG-BQ-03) : seul le But est gardé.
    if (!me.goalUnitId) {
      await removeGoalsCaches(ctx.ownerId, true);
      return;
    }
    const years = [goal.currentYear];
    const localYear = new Date().getFullYear();
    if (localYear !== goal.currentYear && goal.openYears?.includes(localYear)) years.push(localYear);
    for (const y of years) {
      await fetchInto(ctx.ownerId, goalsPledgesResource(y), () => fetchMyMemberPledges(y, cfg));
      await fetchInto(ctx.ownerId, goalsProgressResource(y), () => getMyMemberProgress(y, cfg));
    }
  },
});

// ─── Compte (RG-HL-42 / RG-HL-48) ─────────────────────────────────────────────────────────────

registerOfflineAccountHooks({
  async claim(ownerId) {
    await goalsLocal.load(ownerId);
    await reconcileGoalsLocal(true);
  },
  release() {
    releaseGoalsLocal();
  },
});

// ─── Traduction des refus (contrat §7.6) ──────────────────────────────────────────────────────

registerFailureNamespace('errors.goals', [
  'DEADLINE_PASSED',
  'PLEDGE_LOCKED',
  'NO_ASSEMBLY_ATTACHMENT',
  'USER_NO_GOAL_UNIT',
  'YEAR_NOT_OPEN',
  'NO_PLEDGE_TO_SUBMIT',
  'ALREADY_SUBMITTED',
  'CATEGORY_GOAL_MISMATCH',
  'PROGRESS_VALUE_REQUIRED',
  'MEMBER_ALREADY_SUBMITTED',
  'REMINDER_ALREADY_SENT',
  'STRUCTURE_NAME_EXISTS',
  'ASSEMBLY_MINISTRY_MISMATCH',
  'SCOPE_REQUIRED',
  'SCOPE_ID_REQUIRED',
]);
registerFailureNamespace('offline.goals.errors', [
  'PROGRESS_CLIENT_ID_CONFLICT',
  'PROGRESS_AMOUNT_REQUIRED',
  'PROGRESS_COUNT_REQUIRED',
]);

export type { GoalsLocal };
