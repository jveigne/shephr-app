import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Input, Modal } from './ui';
import { useToast } from './Toast';
import { hierarchyAccessDenied, type ModuleAccessDeniedDetails } from '../services/entitlementsApi';
import {
  createAssemblyGuest,
  updateAssemblyGuest,
  type AssemblyGuest,
  type AssemblyGuestKind,
} from '../services/assemblyApi';

// ---------------------------------------------------------------------------------------------
//  Personnes sans l'application — lot « JRN » (JP 30/11, contrat `30_11_2026/03` §8.1). Éditeur
//  d'une fiche (création ou nom + type). D-HIS-04 (JP 30/11, contrat `30_11_2026/04` §6.1) : déplacé
//  d'`pages/Assembly.tsx` vers ce composant, à l'identique, pour servir aussi la saisie de
//  l'historique du Message de Bertoua (`components/StudyBackfillModal.tsx`). Le serveur reste juge :
//  403 `HIERARCHIE_SUIVI` → `onLocked` (verrou Caleb), jamais un toast.
// ---------------------------------------------------------------------------------------------

/** D-OFF-02 (JP 27/10) : remonte un 403 `HIERARCHIE_SUIVI` d'une assemblée vers la page (verrou Caleb). */
export type GuestOnLocked = (unitId: string, denied: ModuleAccessDeniedDetails) => void;

const errCode = (err: unknown): string | null =>
  (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? null;

const errMsg = (err: unknown, fallback: string) =>
  (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

/** Erreur d'une écriture sur une personne sans l'application : verrou Caleb, sinon toast traduit. */
export function useGuestErrorHandler(unitId: string, onLocked: GuestOnLocked) {
  const { t } = useTranslation();
  const { push } = useToast();
  return (err: unknown) => {
    const denied = hierarchyAccessDenied(err);
    if (denied) {
      onLocked(unitId, denied);
      return;
    }
    const code = errCode(err);
    push({
      kind: 'error',
      title: t('assembly.saveFailed'),
      msg: code
        ? t(`assembly.errors.${code}`, { defaultValue: errMsg(err, t('common.error')) })
        : errMsg(err, t('common.error')),
    });
  };
}

/** Création (sans `guest`) ou modification (nom + type) d'une personne sans l'application. */
export function AssemblyGuestFormModal({
  unitId,
  guest,
  onClose,
  onSaved,
  onLocked,
}: {
  unitId: string;
  guest?: AssemblyGuest;
  onClose: () => void;
  onSaved?: (g: AssemblyGuest) => void;
  onLocked: GuestOnLocked;
}) {
  const { t } = useTranslation();
  const { push } = useToast();
  const qc = useQueryClient();
  const onError = useGuestErrorHandler(unitId, onLocked);
  const [name, setName] = useState(guest?.displayName ?? '');
  // Q6 (JP 30/11) : type par défaut à l'ajout = Invité.
  const [kind, setKind] = useState<AssemblyGuestKind>(guest?.kind ?? 'INVITE');
  const trimmed = name.trim().replace(/\s+/g, ' ');

  const saveM = useMutation({
    mutationFn: () =>
      guest
        ? updateAssemblyGuest(guest.id, { displayName: trimmed, kind })
        : createAssemblyGuest(unitId, { displayName: trimmed, kind }),
    onSuccess: (g) => {
      qc.invalidateQueries({ queryKey: ['assembly', 'guests', unitId] });
      push({ kind: 'ok', title: guest ? t('assembly.guests.saved') : t('assembly.guests.created') });
      onSaved?.(g);
      onClose();
    },
    onError,
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={guest ? t('common.edit') : t('assembly.guests.add')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            disabled={trimmed.length === 0 || trimmed.length > 120 || saveM.isPending}
            onClick={() => saveM.mutate()}
          >
            {saveM.isPending ? t('common.saving') : guest ? t('common.save') : t('common.add')}
          </Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Field label={t('assembly.guests.name')}>
          <Input
            autoFocus
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && trimmed.length > 0 && !saveM.isPending) saveM.mutate();
            }}
          />
        </Field>
        <Field label={t('assembly.guests.kind')}>
          <div style={{ display: 'flex', gap: 4 }}>
            {(['FRERE', 'INVITE'] as const).map((k) => (
              <Button key={k} size="sm" variant={kind === k ? 'primary' : 'ghost'} onClick={() => setKind(k)}>
                {t(`assembly.guests.kind${k}`)}
              </Button>
            ))}
          </div>
        </Field>
        {!guest && (
          <p style={{ margin: 0, fontSize: 12, color: 'var(--ink-500)', lineHeight: 1.45 }}>{t('assembly.guests.addHint')}</p>
        )}
      </div>
    </Modal>
  );
}
