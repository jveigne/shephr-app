import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../components/Icon';
import { Button, Field, Input } from '../components/ui';
import { firstPasswordChange } from '../services/passwordResetApi';
import type { AuthResponse } from '../services/authApi';

export const PASSWORD_MIN = 8;

/**
 * Première connexion — JP 29/12, contrat 29_12_2026/02 §4.3. Le serveur a refusé d'ouvrir une session
 * tant que le mot de passe est provisoire (422 `PASSWORD_CHANGE_REQUIRED`, sans jeton). Le mot de passe
 * provisoire ne vit qu'en mémoire (`currentPassword`, prop de `/login`) : jamais dans l'URL ni le stockage.
 */
export function FirstPasswordChange({
  identifier,
  currentPassword,
  onSession,
  onCancel,
}: {
  identifier: string;
  currentPassword: string;
  onSession: (res: AuthResponse) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (loading) return;
    if (password.length < PASSWORD_MIN) return setError(t('firstPassword.tooShort', { min: PASSWORD_MIN }));
    if (password !== confirm) return setError(t('firstPassword.mismatch'));
    if (password === currentPassword) return setError(t('firstPassword.unchanged'));
    setError(null);
    setLoading(true);
    try {
      await onSession(await firstPasswordChange({ identifier, currentPassword, newPassword: password }));
    } catch (err) {
      const res = (err as { response?: { status?: number; data?: { error?: string; message?: string } } }).response;
      if (res?.data?.error === 'PASSWORD_CHANGE_NOT_REQUIRED') setError(t('firstPassword.notRequired'));
      else if (res?.status === 401) setError(t('firstPassword.credentialsChanged'));
      else if (res?.status === 429) setError(t('firstPassword.rateLimited'));
      else setError(res?.data?.message ?? t('common.retryLater'));
      setLoading(false);
    }
  };

  const type = show ? 'text' : 'password';
  return (
    <>
      <h1>{t('firstPassword.title')}</h1>
      <div className="sub">{t('firstPassword.intro')}</div>
      <form className="form" onSubmit={submit}>
        {/* Pour que le gestionnaire de mots de passe rattache le nouveau au bon identifiant. */}
        <input type="text" value={identifier} autoComplete="username" readOnly hidden />
        <Field label={t('firstPassword.newLabel')} hint={t('firstPassword.hint', { min: PASSWORD_MIN })}>
          <Input
            type={type}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            icon={<Icon name="lock" size={15} />}
            autoComplete="new-password"
            autoFocus
            required
          />
        </Field>
        <Field label={t('firstPassword.confirmLabel')}>
          <Input
            type={type}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            icon={<Icon name="lock" size={15} />}
            autoComplete="new-password"
            required
          />
        </Field>
        <Button variant="ghost" size="sm" iconL={<Icon name={show ? 'eyeOff' : 'eye'} size={14} />} onClick={() => setShow((s) => !s)} style={{ alignSelf: 'flex-start' }}>
          {t(show ? 'firstPassword.hide' : 'firstPassword.show')}
        </Button>
        <Button type="submit" variant="primary" disabled={loading} style={{ justifyContent: 'center', padding: '12px 14px' }}>
          {loading ? t('login.connecting') : t('firstPassword.submit')}
        </Button>
        {error && <div className="err" role="alert">{error}</div>}
        <Button variant="ghost" onClick={onCancel} disabled={loading} style={{ justifyContent: 'center' }}>
          {t('forgotPassword.backToLogin')}
        </Button>
      </form>
    </>
  );
}
