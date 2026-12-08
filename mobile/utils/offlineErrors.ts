import { STUDY_ERROR_CODES } from '@/services/assemblyApi';
import type { SendFailure } from '@/services/offline/outbox';
import i18n from '@/utils/i18n/i18n';
import { failureNamespaceKey } from '@/services/offline/lotKit';

/**
 * D-HL-11 (JP 07/12, lot OFF-0) — raison affichée d'un envoi refusé ou en attente (contrat 07_12_2026/02 §3.8.1),
 * pour l'écran « Synchronisation » et les écrans des modules (OFF-1 : copies et séances locales).
 */

type T = (key: string, options?: Record<string, unknown>) => string;

/**
 * Refus : `study.errors.{code}` (code de `STUDY_ERROR_CODES`), puis les espaces enregistrés par les lots
 * (`registerFailureNamespace`, D-HL-15 — avenant A1, JP 07/12), puis `offline.errors.{code}`, le message, le générique.
 */
export function offlineFailureReason(f: SendFailure, t: T): string {
  const code = f.code;
  if (code && STUDY_ERROR_CODES.includes(code)) return t(`study.errors.${code}`);
  const lotKey = code ? failureNamespaceKey(code) : null;
  if (lotKey) return t(lotKey);
  if (code && i18n.exists(`offline.errors.${code}`)) return t(`offline.errors.${code}`);
  if (f.message) return f.message;
  return t('offline.errors.generic');
}

/** Attente : pas de réseau et session expirée d'abord, puis comme un refus. */
export function offlineWaitingReason(f: SendFailure, t: T): string {
  if (f.status === null) return t('offline.errors.network');
  if (f.status === 401) return t('offline.errors.sessionExpired');
  return offlineFailureReason(f, t);
}
