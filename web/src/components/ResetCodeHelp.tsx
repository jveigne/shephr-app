import { useTranslation } from 'react-i18next';
import { Button } from './ui';
import { contactWhatsapp, useContactSettings } from '../services/contactApi';

/**
 * JP 30/12 : un identifiant n'est pas toujours une adresse e-mail. Sans e-mail, la personne écrit à
 * l'administrateur sur WhatsApp ; il génère un code au back-office et le lui envoie.
 * Affiché à TOUT LE MONDE : le montrer seulement aux comptes sans e-mail révélerait qu'un compte existe.
 */
export function ResetCodeHelp({ identifier, onNewCode }: {
  identifier: string;
  /** Saisie fermée (code expiré, trop d'essais) : la rouvre pour un nouveau code reçu par WhatsApp. */
  onNewCode?: () => void;
}) {
  const { t } = useTranslation();
  useContactSettings();
  const id = identifier.trim();
  const text = id ? t('forgotPassword.whatsappText', { identifier: id, interpolation: { escapeValue: false } }) : t('forgotPassword.whatsappTextNoId');
  return (
    <div style={{ marginTop: 16, padding: 14, border: '1px solid var(--line-soft)', borderRadius: 'var(--radius)' }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--ink-700)' }}>{t('forgotPassword.noEmailTitle')}</div>
      <p style={{ margin: '4px 0 12px', fontSize: 13.5, lineHeight: 1.5, color: 'var(--ink-600)' }}>{t('forgotPassword.noEmail')}</p>
      <a
        href={contactWhatsapp(text)}
        target="_blank"
        rel="noreferrer"
        style={{
          display: 'block', textAlign: 'center', padding: '10px 14px', borderRadius: 'var(--radius)',
          border: '1px solid var(--green-600)', color: 'var(--green-700)', fontWeight: 600, fontSize: 14, textDecoration: 'none',
        }}
      >
        {t('forgotPassword.askWhatsapp')}
      </a>
      {onNewCode && (
        <Button variant="ghost" onClick={onNewCode} style={{ justifyContent: 'center', width: '100%', marginTop: 8 }}>
          {t('forgotPassword.enterNewCode')}
        </Button>
      )}
    </div>
  );
}
