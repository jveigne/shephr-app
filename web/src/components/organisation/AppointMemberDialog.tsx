import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Field, Select } from '../ui';
import { addCoLeader, listAssemblyMembers, type CoLeaderRole } from '../../services/organisationApi';
import { CoRoleFields, FormModal, errMsg, useOrgMutation } from './shared';

/**
 * JP 29/12 : un dirigeant nomme dirigeant un membre de SON assemblée. Il s'ajoute à la suite des autres ; le
 * dirigeant principal ne change pas. Le rôle est facultatif. Retirer un dirigeant reste à l'administrateur.
 */
export function AppointMemberDialog({ assembly, onClose }: { assembly: { id: string; name: string }; onClose: () => void }) {
  const { t } = useTranslation();
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState<CoLeaderRole | ''>('');
  const [label, setLabel] = useState('');
  const membersQ = useQuery({ queryKey: ['org', 'members', assembly.id], queryFn: () => listAssemblyMembers(assembly.id), retry: false });
  const choices = (membersQ.data ?? []).filter((m) => m.active && !m.isLeader);
  const save = useOrgMutation(
    () => addCoLeader(assembly.id, { userId, coRole: role || undefined, coRoleLabel: role === 'AUTRE' ? label.trim() : undefined }),
    t('org.saved'),
    onClose,
  );
  return (
    <FormModal
      title={t('org.appointMember')}
      sub={assembly.name}
      onClose={onClose}
      onSubmit={() => save.mutate(undefined)}
      valid={!!userId && (role !== 'AUTRE' || label.trim().length > 0)}
      pending={save.isPending}
      submitLabel={t('org.appoint')}
    >
      <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-600)' }}>{t('org.appointMemberHint')}</p>
      {membersQ.isError ? (
        <span className="err">{errMsg(membersQ.error, t('org.loadFailed'))}</span>
      ) : membersQ.isSuccess && choices.length === 0 ? (
        <span className="hint">{t('org.appointMemberNone')}</span>
      ) : (
        <Field label={t('org.person')}>
          <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">{t(membersQ.isLoading ? 'common.loading' : 'common.choose')}</option>
            {choices.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
          </Select>
        </Field>
      )}
      <CoRoleFields role={role} label={label} onRole={setRole} onLabel={setLabel} />
    </FormModal>
  );
}
