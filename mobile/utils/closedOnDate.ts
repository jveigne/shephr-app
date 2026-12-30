import type { SendFailure } from '@/services/offline/outbox';

/**
 * JP 29/12 (contrat 29_12_2026/02 §8 et §10.2) — une saisie datée APRÈS l'arrêt ou la fermeture de l'assemblée est
 * refusée (422, ou élément REJECTED de l'Étude) avec `details = { assemblyId, status, effectiveDate }`. Datée du jour
 * même ou d'avant, elle passe. Elle reste sur le téléphone, « Non envoyé », et n'est jamais rejouée toute seule.
 */
export const ASSEMBLY_CLOSED_ON_DATE = 'ASSEMBLY_CLOSED_ON_DATE';

/**
 * Refus que l'assemblée ou le droit de la personne expliquent, sans faute de sa part : jamais purgés tout seuls après
 * 30 jours (Q12), seule la personne les retire.
 */
export function keptUntilRemoved(f: { code: string | null } | null | undefined): boolean {
  return f?.code === ASSEMBLY_CLOSED_ON_DATE || f?.code === 'UNAUTHORIZED_ACCESS';
}

/** `2026-11-30` → `30/11/2026` (date locale, sans fuseau) ; null si ce n'en est pas une. */
export function isoDayToText(iso: unknown): string | null {
  const m = typeof iso === 'string' ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null;
  return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
}

/** Jour d'effet et nature de l'arrêt, null pour un autre refus. */
export function closedOn(f: Pick<SendFailure, 'code' | 'details'> | null | undefined): { date: string | null; closed: boolean } | null {
  if (f?.code !== ASSEMBLY_CLOSED_ON_DATE) return null;
  return { date: isoDayToText(f.details?.effectiveDate), closed: f.details?.status === 'FERMEE' };
}
