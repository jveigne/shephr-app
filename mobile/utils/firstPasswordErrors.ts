/** JP 29/12 (contrat 29_12_2026/02 §4.2) — refus de `POST /api/auth/password/first-change` (code dans `error`). */

export const FIRST_PASSWORD_MIN = 8;

const KNOWN = [
  'ACCOUNT_INACTIVE',
  'ACCOUNT_DELETED',
  'PASSWORD_CHANGE_NOT_REQUIRED',
  'PASSWORD_TOO_SHORT',
  'PASSWORD_UNCHANGED',
];

type T = (key: string, options?: Record<string, unknown>) => string;

/** Connexion refusée parce que le mot de passe est provisoire : l'écran propose de le changer. */
export function isPasswordChangeRequired(e: any): boolean {
  return e?.response?.status === 422 && e.response.data?.error === 'PASSWORD_CHANGE_REQUIRED';
}

export function firstPasswordErrorMessage(e: any, t: T): string {
  const res = e?.response;
  if (!res) return t('auth.networkRequired');
  const code = res.data?.error;
  // Réponse perdue après un changement réussi : le provisoire ne vaut plus, le serveur répond 401.
  if (res.status === 401) return t('auth.firstPassword.errors.INVALID_CREDENTIALS');
  if (res.status === 429) {
    const seconds = Number(res.headers?.['retry-after']);
    const minutes = Math.max(1, Math.ceil((Number.isFinite(seconds) && seconds > 0 ? seconds : 60) / 60));
    return t('passwordReset.errors.TOO_MANY_REQUESTS', { minutes });
  }
  if (typeof code === 'string' && KNOWN.includes(code)) return t(`auth.firstPassword.errors.${code}`);
  return t('passwordReset.errors.generic');
}
