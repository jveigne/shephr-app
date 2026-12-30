import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Field, Input, Picker, Select } from '../ui';
import type { Language } from '../../services/authApi';
import {
  createAssembly,
  listCentres,
  listQuartiers,
  listTeams,
  updateAssembly,
  type AssemblyInput,
  type OrgAssembly,
  type OrgCity,
  type Ref,
} from '../../services/organisationApi';
import { DesignationSearch, FormModal, today, useOrgMutation, type PersonChoice } from './shared';

/** Une étiquette archivée reste posée sur l'assemblée : elle doit rester lisible dans la liste de choix. */
const withCurrent = (list: Ref[], current: Ref | null | undefined) =>
  current && !list.some((x) => x.id === current.id) ? [current, ...list] : list;

/**
 * Création et modification d'une assemblée (contrat 29_12_2026/02 §6.5). Équipe, centre et quartier sont
 * facultatifs ; choisir un centre impose son équipe, on n'envoie alors que `centreId`.
 */
export function AssemblyForm({
  city,
  assembly,
  onClose,
  onSaved,
}: {
  city: OrgCity;
  assembly?: OrgAssembly;
  onClose: () => void;
  onSaved: (a: OrgAssembly) => void;
}) {
  const { t } = useTranslation();
  const { manageCity, manageTeamIds } = city.capabilities;
  /** Administrateur d'équipe : il crée dans ses équipes, et ne déplace jamais une assemblée. */
  const teamAdminOnly = !manageCity && manageTeamIds.length > 0;
  const teamLocked = assembly ? !assembly.actions.changeTeam : teamAdminOnly && manageTeamIds.length === 1;

  const [name, setName] = useState(assembly?.name ?? '');
  const [language, setLanguage] = useState<Language>(assembly?.language ?? 'FR');
  const [teamId, setTeamId] = useState(assembly ? assembly.team?.id ?? '' : teamLocked ? manageTeamIds[0] : '');
  const [centreId, setCentreId] = useState(assembly?.centre?.id ?? '');
  const [quartierId, setQuartierId] = useState(assembly?.quartier?.id ?? '');
  const [openedOn, setOpenedOn] = useState(assembly?.openedOn ?? '');
  const [principal, setPrincipal] = useState<PersonChoice | null>(null);

  const teamsQ = useQuery({ queryKey: ['org', 'teams', city.id, false], queryFn: () => listTeams(city.id) });
  const centresQ = useQuery({ queryKey: ['org', 'centres', city.id, false], queryFn: () => listCentres(city.id) });
  const quartiersQ = useQuery({ queryKey: ['org', 'quartiers', city.id, 'ACTIVE'], queryFn: () => listQuartiers(city.id) });

  const teams = withCurrent(
    (teamsQ.data ?? []).filter((x) => assembly || !teamAdminOnly || manageTeamIds.includes(x.id)),
    assembly?.team,
  );
  const allowed = new Set(teams.map((x) => x.id));
  const centres = (centresQ.data ?? []).filter((c) => (teamId ? c.team.id === teamId : !teamLocked && allowed.has(c.team.id)));
  const centreOptions = withCurrent(centres, assembly?.centre?.id === centreId ? assembly.centre : null);
  const quartiers = withCurrent(quartiersQ.data ?? [], assembly?.quartier);

  const pickCentre = (id: string) => {
    setCentreId(id);
    const team = centresQ.data?.find((c) => c.id === id)?.team.id;
    if (team) setTeamId(team);
  };
  const pickTeam = (id: string) => {
    setTeamId(id);
    if (centresQ.data?.find((c) => c.id === centreId)?.team.id !== id) setCentreId('');
  };

  const save = useOrgMutation(
    (body: AssemblyInput) => (assembly ? updateAssembly(assembly.id, body) : createAssembly(city.id, body)),
    t(assembly ? 'org.saved' : 'units.created'),
    onSaved,
  );

  const submit = () => {
    if (!assembly) {
      save.mutate({
        name: name.trim(),
        language,
        ...(centreId ? { centreId } : teamId ? { teamId } : {}),
        ...(quartierId ? { quartierId } : {}),
        ...(openedOn ? { openedOn } : {}),
        ...(principal ? { principalUserId: principal.id } : {}),
      });
      return;
    }
    const body: AssemblyInput = {};
    if (name.trim() !== assembly.name) body.name = name.trim();
    if (language !== assembly.language) body.language = language;
    if (quartierId !== (assembly.quartier?.id ?? '')) body.quartierId = quartierId || null;
    if (openedOn !== (assembly.openedOn ?? '')) body.openedOn = openedOn || null;
    if (centreId !== (assembly.centre?.id ?? '')) body.centreId = centreId || null;
    if (!centreId && teamId !== (assembly.team?.id ?? '')) body.teamId = teamId || null;
    if (Object.keys(body).length === 0) onClose();
    else save.mutate(body);
  };

  const option = (x: Ref) => ({ id: x.id, label: x.name });
  const none = { id: '', label: t('common.noneOption') };
  return (
    <FormModal
      title={t(assembly ? 'units.editTitle' : 'units.newTitle')}
      sub={city.name}
      onClose={onClose}
      onSubmit={submit}
      valid={name.trim().length > 0 && !(teamAdminOnly && !assembly && !teamId)}
      pending={save.isPending}
      submitLabel={assembly ? undefined : t('common.create')}
    >
      <Field label={t('units.nameLabel')}>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={255} autoFocus required />
      </Field>
      <Field label={t('units.languageLabel')}>
        <Select value={language} onChange={(e) => setLanguage(e.target.value as Language)}>
          {(['FR', 'EN'] as const).map((l) => <option key={l} value={l}>{t(`units.languages.${l}`)}</option>)}
        </Select>
      </Field>
      {teams.length > 0 && (
        <Field label={t('org.team')} hint={teamLocked ? undefined : teamAdminOnly ? undefined : t('common.optional')}>
          <Picker
            value={teamId}
            onChange={pickTeam}
            options={teamAdminOnly && !assembly ? teams.map(option) : [none, ...teams.map(option)]}
            placeholder={t('common.choose')}
            disabled={teamLocked}
          />
        </Field>
      )}
      {(centresQ.data?.length ?? 0) > 0 && (
        <Field label={t('org.centre')} hint={t('org.centreHint')}>
          <Picker value={centreId} onChange={pickCentre} options={[none, ...centreOptions.map(option)]} placeholder={t('common.choose')} />
        </Field>
      )}
      {quartiers.length > 0 && (
        <Field label={t('org.quartier')} hint={t('common.optional')}>
          <Picker value={quartierId} onChange={setQuartierId} options={[none, ...quartiers.map(option)]} placeholder={t('common.choose')} />
        </Field>
      )}
      <Field label={t('org.openedOn')} hint={t('common.optional')}>
        <Input type="date" value={openedOn} max={today()} onChange={(e) => setOpenedOn(e.target.value)} />
      </Field>
      {!assembly && (
        <Field label={t('org.principal')} hint={t('org.principalOptional')}>
          <DesignationSearch city={city} value={principal} onChange={setPrincipal} />
        </Field>
      )}
    </FormModal>
  );
}
