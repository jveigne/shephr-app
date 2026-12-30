import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../Icon';
import { Button, Checkbox, Modal } from '../ui';
import { printHtml } from '../../utils/printHtml';

export interface Credentials { fullName: string; username: string; password: string }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Remise des identifiants — JP 29/12, contrat 29_12_2026/02 §11.1 n°4. L'app n'envoie rien : l'administrateur
 * remet lui-même l'identifiant et le mot de passe provisoire, affichés une seule fois. Ni Échap ni clic
 * extérieur ne ferment la fenêtre. Le mot de passe ne vit que dans l'état du parent : jamais dans un cache
 * ni un stockage.
 */
export function CredentialsModal({ value, onClose }: { value: Credentials; onClose: () => void }) {
  const { t } = useTranslation();
  const [noted, setNoted] = useState(false);
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const site = window.location.origin;

  const lines: [string, string][] = [
    [t('org.credentials.username'), value.username],
    [t('org.credentials.password'), value.password],
    [t('org.credentials.site'), site],
  ];

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(lines.map(([k, v]) => `${k} : ${v}`).join('\n'));
      setState('copied');
    } catch {
      setState('failed');
    }
  };
  const print = () =>
    printHtml(
      `<!doctype html><html><head><meta charset="utf-8"><title>Shephr</title></head><body style="font-family:sans-serif;padding:32px"><h1 style="font-size:20px">Shephr — ${esc(value.fullName)}</h1>${lines
        .map(([k, v]) => `<p>${esc(k)}<br><strong style="font:600 18px monospace">${esc(v)}</strong></p>`)
        .join('')}<p>${esc(t('org.credentials.firstLogin'))}</p></body></html>`,
    ).catch(() => setState('failed'));

  return (
    <Modal
      open
      onClose={() => undefined}
      title={t('org.credentials.title')}
      sub={value.fullName}
      footer={<Button variant="primary" disabled={!noted} onClick={onClose}>{t('common.close')}</Button>}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <dl style={{ margin: 0, padding: 16, borderRadius: 'var(--radius)', border: '1px solid var(--line)', display: 'grid', gap: 10 }}>
          {lines.map(([k, v]) => (
            <div key={k}>
              <dt style={{ fontSize: 12.5, color: 'var(--ink-500)' }}>{k}</dt>
              <dd style={{ margin: 0, fontFamily: 'var(--font-mono)', fontSize: 17, fontWeight: 600, userSelect: 'all', overflowWrap: 'anywhere' }}>{v}</dd>
            </div>
          ))}
        </dl>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Button iconL={<Icon name="copy" size={14} />} onClick={() => void copy()}>{t('common.copy')}</Button>
          <Button iconL={<Icon name="download" size={14} />} onClick={() => void print()}>{t('org.credentials.print')}</Button>
          <span role="status" className={state === 'failed' ? 'err' : 'hint'}>
            {state === 'copied' ? t('org.credentials.copied') : state === 'failed' ? t('org.credentials.copyFailed') : ''}
          </span>
        </div>
        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: 'var(--ink-700)' }}>
          <strong>{t('org.credentials.once')}</strong> {t('org.credentials.firstLogin')}
        </p>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 14, cursor: 'pointer' }}>
          <Checkbox checked={noted} onChange={setNoted} />
          {t('org.credentials.noted')}
        </label>
      </div>
    </Modal>
  );
}
