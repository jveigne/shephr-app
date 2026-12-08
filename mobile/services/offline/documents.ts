import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiClient } from '@/services/apiClient';
import { isAttachedAccount } from '@/services/authApi';
import type { DocumentCategoryItem, DocumentListItem } from '@/services/documentsApi';
import { adoptLegacyReadStore, DOCUMENTS_READ, purgeOrphanPdfs } from '@/services/documentReadCache';
import { readCachedSession } from '@/services/sessionCache';
import { removeOwned, writeOwned } from '@/services/offline/ownedStore';
import { registerDownloadTask } from '@/services/offline/orchestrator';
import { toSendFailure } from '@/services/offline/outbox';
import { registerOfflineAccountHooks } from '@/services/offline/session';
import { pinned } from '@/services/offline/lotKit';
import { taskAccount } from '@/services/offline/careKit';

/**
 * D-HL-27 (JP 07/12, lot OFF-5, contrat 07_12_2026/04 §8.3) — ENREGISTREMENTS hors ligne des Documents, chargés par
 * effet de bord depuis `components/OfflineSync` (avenant A1, §2.6) :
 * <ul>
 *   <li>tâche `documents.pack` (6 h) : liste et dossiers du compte, 2 requêtes, AUCUN PDF (plan §6 : données mobiles,
 *       Q16) — seuls les PDF complets déjà lus restent lisibles hors ligne (`documentReadCache`, 50 documents / 150 Mo) ;</li>
 *   <li>prise de possession : l'ancienne mémoire d'appareil `shephr.documents.read.v1` est REPRISE par le compte de la
 *       session d'avant la mise à jour (D-HL-43, JP 08/12), retirée sans reprise pour tout autre compte, puis les PDF
 *       ORPHELINS du cache disque sont supprimés (D3).</li>
 * </ul>
 */

export const DOCUMENTS_LIST = 'documents.list';
export const DOCUMENTS_CATEGORIES = 'documents.categories';
export const DOCUMENTS_LIST_MAX_AGE = 30 * 60_000;
export const DOCUMENTS_CATEGORIES_MAX_AGE = 6 * 3600_000;

const BASE = '/api/church/documents';
const LEGACY_READ_KEY = 'shephr.documents.read.v1';

registerDownloadTask({
  id: 'documents.pack',
  minIntervalMs: 6 * 3600_000,
  full: true,
  async run(ctx) {
    const account = await taskAccount(ctx, true);
    // RG-HL-46 : module coupé (RG-06) ou compte non rattaché → caches retirés (PDF gardés compris), tâche réussie.
    if (!account.modules.includes('DOCUMENTS') || !isAttachedAccount(account.me)) {
      await removeOwned(ctx.ownerId, DOCUMENTS_LIST);
      await removeOwned(ctx.ownerId, DOCUMENTS_CATEGORIES);
      await removeOwned(ctx.ownerId, DOCUMENTS_READ);
      await purgeOrphanPdfs(ctx.ownerId);
      return;
    }
    const opts = pinned(ctx.token);
    let list: DocumentListItem[];
    let categories: DocumentCategoryItem[];
    try {
      [list, categories] = await Promise.all([
        apiClient.get<DocumentListItem[]>(BASE, opts).then((r) => r.data ?? []),
        apiClient.get<DocumentCategoryItem[]>(`${BASE}/categories`, opts).then((r) => r.data ?? []),
      ]);
    } catch (e) {
      // RG-HL-46 : refus de DROIT (403 à code : MODULE_ACCESS_DENIED, DOCUMENT_JOIN_REQUIRED) → ressources retirées, tâche
      // réussie ; transport, 401, jeton refusé (403 sans code), 5xx → l'échec remonte (rien n'est effacé).
      const f = toSendFailure(e);
      if (f.status !== 403 || !f.code || !/^[A-Z][A-Z0-9_]*$/.test(f.code)) throw e;
      await removeOwned(ctx.ownerId, DOCUMENTS_LIST);
      await removeOwned(ctx.ownerId, DOCUMENTS_CATEGORIES);
      return;
    }
    await writeOwned(ctx.ownerId, DOCUMENTS_LIST, list);
    await writeOwned(ctx.ownerId, DOCUMENTS_CATEGORIES, categories);
  },
});

registerOfflineAccountHooks({
  async claim(ownerId, token) {
    // D-HL-43 (JP 08/12, « garder sur le téléphone comme avant ») : l'ancienne mémoire d'appareil est REPRISE par le
    // compte de la session d'avant la mise à jour (même jeton dans `sessionCache`), AVANT la purge des orphelins — sinon
    // tous les PDF déjà lus seraient supprimés. Un autre compte (ou un compte inconnu) ne la reprend jamais : elle est
    // alors retirée sans reprise (RG-HL-31). L'ancienne clé n'est retirée qu'une fois la reprise écrite.
    let legacy: unknown = null;
    try {
      const raw = await AsyncStorage.getItem(LEGACY_READ_KEY);
      legacy = raw ? JSON.parse(raw) : null;
    } catch {
      legacy = null;
    }
    let removeLegacy = true;
    if (legacy) {
      const previous = await readCachedSession(token).catch(() => null);
      if (previous?.userId === ownerId) removeLegacy = await adoptLegacyReadStore(ownerId, legacy);
    }
    if (removeLegacy) {
      try {
        await AsyncStorage.removeItem(LEGACY_READ_KEY);
      } catch {
        // Retenté à la prochaine prise de possession.
      }
    }
    await purgeOrphanPdfs(ownerId);
  },
});
