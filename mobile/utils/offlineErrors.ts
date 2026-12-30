import { STUDY_ERROR_CODES } from '@/services/assemblyApi';
import { isSessionRefusal, type SendFailure } from '@/services/offline/outbox';
import i18n from '@/utils/i18n/i18n';
import { failureNamespaceKey } from '@/services/offline/lotKit';
import { ASSEMBLY_CLOSED_ON_DATE, closedOn } from '@/utils/closedOnDate';

/**
 * D-HL-11 (JP 07/12, lot OFF-0) — raison affichée d'un envoi refusé ou en attente (contrat 07_12_2026/02 §3.8.1),
 * pour l'écran « Synchronisation » et les écrans des modules (OFF-1 : copies et séances locales).
 */

type T = (key: string, options?: Record<string, unknown>) => string;

/** Codes communs à tous les modules : le libellé de l'Étude n'est pas pour les autres. */
const GENERIC_CODES = ['UNAUTHORIZED_ACCESS', 'RESOURCE_NOT_FOUND', 'MODULE_ACCESS_DENIED'];

/**
 * Refus : les deux refus du lot Yaoundé d'abord (JP 29/12, contrat 29_12_2026/02 §10.2 : assemblée arrêtée ou fermée à
 * cette date, avec le jour ; droit perdu, « votre saisie est gardée »), puis `study.errors.{code}` (code de
 * `STUDY_ERROR_CODES`), les espaces enregistrés par les lots (`registerFailureNamespace`, D-HL-15 — avenant A1,
 * JP 07/12), `offline.errors.{code}`, le message, le générique. `kind` (genre de l'élément) précise le texte.
 */
export function offlineFailureReason(f: SendFailure, t: T, kind?: string): string {
  const code = f.code;
  if (code === ASSEMBLY_CLOSED_ON_DATE) {
    const c = closedOn(f);
    if (!c?.date) return f.message ?? t('offline.errors.ASSEMBLY_CLOSED_ON_DATE');
    return t(c.closed ? 'offline.closedOn.closed' : 'offline.closedOn.inactive', { date: c.date });
  }
  if (code === 'UNAUTHORIZED_ACCESS') {
    const leaderOnly = !!kind && (kind.startsWith('assembly.') || kind === 'study.pilot');
    return t(leaderOnly ? 'offline.errors.notLeaderAnymore' : 'offline.errors.UNAUTHORIZED_ACCESS');
  }
  const studyLabel = !kind || kind.startsWith('study.') || !GENERIC_CODES.includes(code ?? '');
  if (code && studyLabel && STUDY_ERROR_CODES.includes(code)) return t(`study.errors.${code}`);
  const lotKey = code ? failureNamespaceKey(code) : null;
  if (lotKey) return t(lotKey);
  if (code && i18n.exists(`offline.errors.${code}`)) return t(`offline.errors.${code}`);
  if (f.message) return f.message;
  return t('offline.errors.generic');
}

/** Attente : pas de réseau et session expirée d'abord, puis comme un refus. */
export function offlineWaitingReason(f: SendFailure, t: T, kind?: string): string {
  if (f.status === null) return t('offline.errors.network');
  if (isSessionRefusal(f)) return t('offline.errors.sessionExpired');
  return offlineFailureReason(f, t, kind);
}
