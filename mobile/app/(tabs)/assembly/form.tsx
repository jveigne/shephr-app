import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator, Switch } from 'react-native';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Label from '@/components/Label';
import Button from '@/components/Button';
import Chip from '@/components/Chip';
import ErrorBanner from '@/components/ErrorBanner';
import MeetingReportCard from '@/components/MeetingReportCard';
import CalebAssemblyLock from '@/components/CalebAssemblyLock';
import Field from '@/components/Field';
import AssemblyGuestEditor, { GuestKindBadge, type SavedGuest } from '@/components/AssemblyGuestEditor';
import { DatePickerModal } from '@/components/DeclarationForm';
import { colors, fonts, radii } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import {
  getMeeting,
  getRoster,
  getUnitProgress,
  listAssemblyGuests,
  listAssemblyUnits,
  listTeachingModules,
  type AssemblyGuest,
  type AssemblyGuestKind,
  type AssemblyUnit,
  type MeetingDetail,
  type RosterEntry,
  type StudySessionSummary,
  type TeachingChapter,
  type TeachingModule,
  type TeachingPart,
  type UnitProgress,
} from '@/services/assemblyApi';
import { hierarchyAccessDenied } from '@/services/entitlementsApi';
import { useEntitlementsChanged } from '@/hooks/useEntitlementsChanged';
import { useOfflineResource } from '@/services/offline/useOfflineResource';
import { useNetworkStatus } from '@/services/offline/network';
import { isLocalRef, refClientId } from '@/services/offline/lotKit';
import { resolveGuestRef, saveLocalMeeting, serverIdOfLocal, useAssemblyLocal } from '@/services/offline/assemblyLocal';
import { EMPTY_LOCAL, guestChoices, localDetail } from '@/services/offline/assemblyView';
import {
  FRESH,
  RES_MODULES,
  RES_UNITS,
  meetingStamp,
  resGuests,
  resMeeting,
  resProgress,
  resRoster,
} from '@/services/offline/assemblyCache';
import { stateAssembly, useStudyPackage } from '@/services/offline/studyPackage';
import { useStudyLocal } from '@/services/offline/studyLocal';
import { fmtIsoDay, type MeetingReportInput } from '@/utils/meetingReport';
import { parseLocalDate, toLocalDate } from '@/utils/format';
import { isoDayToText } from '@/utils/closedOnDate';
import { notify } from '@/utils/dialogs';

/** Parties portées par des chapitres (module désactivé reconstitué à partir d'un CR), dans l'ordre. */
function partsOf(chapters: TeachingChapter[]): TeachingPart[] {
  const byId = new Map<string, TeachingPart>();
  for (const c of [...chapters].sort((a, b) => a.orderIndex - b.orderIndex)) {
    if (c.partId && c.partNumber != null && !byId.has(c.partId)) {
      byId.set(c.partId, { id: c.partId, number: c.partNumber, title: c.partTitle, orderIndex: byId.size });
    }
  }
  return Array.from(byId.values());
}

interface Person {
  userId: string;
  name: string;
  leader: boolean;
}

/** D-JRN-01 (JP 30/11) : personne sans l'application proposée dans le CR. */
interface GuestOption {
  guestId: string;
  name: string;
  kind: AssemblyGuestKind;
  /** D-HL-22 (JP 07/12) : créée sur ce téléphone, pas encore acceptée par le serveur. */
  pending: boolean;
}

/** RG-JRN-11 (JP 30/11) : plafond des notes et des sujets de prière (contrôlé aussi par le serveur). */
const TEXT_MAX = 5000;

const NONE = 'assembly.none';

/**
 * Formulaire de compte rendu — création (`unitId` + `unitName`) ou modification (`id`).
 * §6.3 plan 23/09 (lot L5), mêmes champs que le web : date, présents (roster, tout cocher /
 * décocher), fraction de pain, module + chapitres (chapitres déjà lus signalés), aperçu du texte
 * §5.4 avec Copier / Partager.
 * - RG-ASM-03 : les présents viennent du roster (MEMBRE + DIRIGEANT_UNITE) ; chapitres d'un seul module.
 * - RG-ASM-07 : en modification, un présent déjà enregistré qui a quitté l'assemblée reste
 *   cochable, sous son nom d'origine (le serveur l'accepte, lot L3).
 * - RG-ASM-02 : seuls les modules actifs sont proposés ; le module (désactivé) d'un CR existant
 *   reste affiché pour ne pas perdre la lecture saisie.
 * - D-ETU-30 (JP 23/10) : en CRÉATION seulement, si le ministère a aussi STUDY, le chapitre d'une
 *   séance d'étude de l'assemblée ouverte le jour du CR (date locale) est pré-coché — tant que le
 *   dirigeant n'a rien coché lui-même ; modifiable. Le lien CR ↔ étude n'est que le catalogue
 *   partagé (D-ETU-29) : rien n'est envoyé au serveur en plus.
 * - D-OFF-02 (JP 27/10) : écrire le CR d'une autre assemblée que l'assemblée gratuite demande en plus
 *   l'offre Caleb — 403 `MODULE_ACCESS_DENIED` / `HIERARCHIE_SUIVI` au chargement → verrou Caleb à la
 *   place du formulaire, jamais un toast.
 * - Lot JRN (JP 30/11, contrat `30_11_2026/03` §8.2) : bloc « Personnes sans l'application »
 *   (D-JRN-01 : non archivées + déjà présentes dans ce CR, même archivées — RG-JRN-06 ; instantané du
 *   CR prioritaire, RG-JRN-08), ajout direct (D-JRN-03, la personne arrive cochée), notes (D-JRN-08)
 *   et sujets de prière confidentiels (D-JRN-09). `guestIds`, `notes`, `prayerTopics` sont TOUJOURS
 *   envoyés (`[]` / `""` pour vider — RG-JRN-10). « Tout cocher » ne coche que les membres.
 *
 * D-HL-16 / D-HL-21 / D-HL-22 (JP 07/12, lot OFF-3, contrat 07_12_2026/04 §6.5) : LOCAL D'ABORD — effectif,
 * modules, avancement, personnes et détail lus en cache (`useOfflineResource`) ; `id` = id du serveur OU `l-{clientId}`
 * d'un CR du téléphone. Enregistrer = objet local (`assembly.local`) puis file (`assembly.meeting`), sans attendre le
 * serveur ; création → `meeting/l-{clientId}`, modification → retour. Une personne ajoutée ici est cochée aussitôt
 * (`l-{clientId}`, « (en attente) »). Sujets de prière dans l'état SEULEMENT si visibles (garde-fou conservé). La
 * suggestion D-ETU-30 lit le paquet hors ligne de l'Étude (séances téléchargées et séances pilotées sur ce téléphone),
 * jamais le réseau. Un refus du serveur (Caleb échu, date déjà prise…) apparaît sur le CR (« Non envoyé »).
 */
export default function MeetingFormScreen() {
  const { t } = useLanguage();
  const { me, hasStudy } = useAuth();
  const ownerId = me?.id ?? null;
  const net = useNetworkStatus();
  const params = useLocalSearchParams<{ id?: string; unitId?: string; unitName?: string }>();
  const localStore = useAssemblyLocal();
  const local = localStore.ownerId && localStore.ownerId === ownerId ? localStore.value : EMPTY_LOCAL;

  // Cible : CR du serveur, CR local (`l-…`, suivi vers l'id du serveur s'il est accepté et retiré), ou création.
  const rawId = params.id || null;
  const rawLocal = rawId && isLocalRef(rawId) ? refClientId(rawId) : null;
  const editLocalObj = rawLocal ? (local.meetings[rawLocal] ?? null) : null;
  const editServerId = rawId
    ? rawLocal
      ? (editLocalObj?.serverId ?? (editLocalObj ? null : serverIdOfLocal(rawLocal)))
      : rawId
    : null;
  const isEdit = !!rawId;
  const editLm =
    editLocalObj ??
    (editServerId ? (Object.values(local.meetings).find((m) => m.serverId === editServerId) ?? null) : null);

  const detailRes = useOfflineResource<MeetingDetail>(
    editServerId ? resMeeting(editServerId) : NONE,
    ({ timeout }) => getMeeting(editServerId!, { timeout }),
    { enabled: !!editServerId, maxAgeMs: FRESH.meeting, revalidateOnFocus: false },
  );
  const serverDetail = detailRes.data;

  const unitId = editLm?.unitId ?? serverDetail?.unitId ?? params.unitId ?? null;
  const rosterRes = useOfflineResource<RosterEntry[]>(
    unitId ? resRoster(unitId) : NONE,
    ({ timeout }) => getRoster(unitId!, { timeout }),
    { enabled: !!unitId, maxAgeMs: FRESH.roster, revalidateOnFocus: false },
  );
  const modulesRes = useOfflineResource<TeachingModule[]>(
    RES_MODULES,
    ({ timeout }) => listTeachingModules({ timeout }),
    { maxAgeMs: FRESH.modules, revalidateOnFocus: false },
  );
  const progressRes = useOfflineResource<UnitProgress>(
    unitId ? resProgress(unitId) : NONE,
    ({ timeout }) => getUnitProgress(unitId!, { timeout }),
    { enabled: !!unitId, maxAgeMs: FRESH.progress, revalidateOnFocus: false },
  );
  const guestsRes = useOfflineResource<AssemblyGuest[]>(
    unitId ? resGuests(unitId) : NONE,
    ({ timeout }) => listAssemblyGuests(unitId!, false, { timeout }),
    { enabled: !!unitId, maxAgeMs: FRESH.guests, revalidateOnFocus: false },
  );
  // JP 29/12 (contrat 29_12_2026/02 §10.5) : assemblée arrêtée ou fermée (dernière liste reçue) → la date s'arrête au
  // jour d'effet. Jamais bloquant : la liste gardée peut dater, le serveur tranche.
  const unitsRes = useOfflineResource<AssemblyUnit[]>(RES_UNITS, ({ timeout }) => listAssemblyUnits({ timeout }), {
    maxAgeMs: FRESH.units,
    revalidateOnFocus: false,
  });
  const unitRow = unitsRes.data?.find((u) => u.id === unitId) ?? null;
  const stoppedOn = unitRow?.status && unitRow.status !== 'ACTIVE' ? (unitRow.statusEffectiveDate ?? null) : null;
  const roster = useMemo(() => rosterRes.data ?? [], [rosterRes.data]);
  const modules = useMemo(() => modulesRes.data ?? [], [modulesRes.data]);
  const readIds = useMemo(
    () => new Set((progressRes.data?.modules ?? []).flatMap((mp) => mp.readChapterIds)),
    [progressRes.data],
  );

  // CR modifié tel qu'il s'affiche : objet local par-dessus le détail du serveur (noms, chapitres, personnes).
  const existing: MeetingDetail | null = useMemo(
    () => (editLm ? localDetail(editLm, local, modulesRes.data, serverDetail) : serverDetail),
    [editLm, local, modulesRes.data, serverDetail],
  );
  const prayerVisible = isEdit ? (editLm?.prayerTopicsVisible ?? serverDetail?.prayerTopicsVisible ?? false) : true;

  const [date, setDate] = useState<Date>(() => new Date());
  const [dateOpen, setDateOpen] = useState(false);
  const [attendeeIds, setAttendeeIds] = useState<Set<string>>(new Set());
  const [breadBreaking, setBreadBreaking] = useState(false);
  const [moduleId, setModuleId] = useState<string | null>(null);
  const [chapterIds, setChapterIds] = useState<Set<string>>(new Set());
  // Lot JRN (JP 30/11).
  const [addedGuests, setAddedGuests] = useState<GuestOption[]>([]);
  const [guestIds, setGuestIds] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState('');
  const [prayerTopics, setPrayerTopics] = useState('');
  const [guestEditorOpen, setGuestEditorOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // Modification : le formulaire est rempli UNE fois, dès que le CR est lisible (cache ou objet local) — une
  // revalidation ultérieure n'écrase jamais la saisie (état dérivé du rendu précédent, sans effet).
  const [filledFrom, setFilledFrom] = useState<string | null>(null);
  // Revue 07/12 (D-HL-21, A6 ; contrat 04 §6.4) : la BASE d'une modification est l'estampille du CR du serveur QUI A
  // REMPLI le formulaire, figée à ce moment — pas celle d'une revalidation arrivée après (le formulaire n'est jamais
  // rempli à nouveau) : sinon le PATCH porterait la base récente et écraserait sans le dire la version d'un co-dirigeant.
  // `undefined` = rempli depuis un objet local (sa propre base fait foi).
  const [filledBase, setFilledBase] = useState<string | null | undefined>(undefined);
  if (isEdit && existing && filledFrom !== rawId) {
    setFilledFrom(rawId);
    setFilledBase(editLm ? undefined : serverDetail ? meetingStamp(serverDetail) : null);
    setDate(parseLocalDate(existing.meetingDate));
    setAttendeeIds(new Set(existing.attendees.map((a) => a.userId)));
    setBreadBreaking(existing.breadBreaking);
    setModuleId(existing.moduleId);
    setChapterIds(new Set(existing.chapters.map((c) => c.id)));
    setGuestIds(new Set(existing.guests.map((g) => g.guestId)));
    setNotes(existing.notes ?? '');
    setPrayerTopics(prayerVisible ? (existing.prayerTopics ?? '') : '');
  }

  const locked =
    detailRes.refused ||
    rosterRes.refused ||
    !!hierarchyAccessDenied(detailRes.error) ||
    !!hierarchyAccessDenied(rosterRes.error);
  const loading = isEdit ? !existing && detailRes.loading : false;
  // Modification d'un CR introuvable sur ce téléphone (jamais ouvert, hors ligne) : rien à éditer.
  const editMissing = isEdit && !existing && !detailRes.loading;
  const rosterMissing = !!unitId && rosterRes.data === null && !rosterRes.loading && !locked;
  const loadError = editMissing || rosterMissing;

  // D-ESS-01 (JP 30/11) : année offerte Caleb activée depuis le verrou → relecture sans relancer l'app (la saisie,
  // déjà remplie, n'est pas écrasée).
  useEntitlementsChanged(() => {
    void Promise.all([detailRes.refresh(), rosterRes.refresh(), guestsRes.refresh()]);
  });
  const retry = () => {
    void Promise.all([detailRes.refresh(), rosterRes.refresh(), modulesRes.refresh(), guestsRes.refresh()]);
  };

  const unitName = editLm?.unitName || existing?.unitName || params.unitName || '';

  // Roster + présents historiques absents du roster (RG-ASM-07) ; nom instantané prioritaire.
  const people: Person[] = useMemo(() => {
    const byId = new Map<string, Person>();
    for (const r of roster) {
      byId.set(r.userId, { userId: r.userId, name: r.fullName, leader: r.role === 'DIRIGEANT_UNITE' });
    }
    for (const a of existing?.attendees ?? []) {
      const cur = byId.get(a.userId);
      byId.set(a.userId, { userId: a.userId, name: cur && a.displayName === '—' ? cur.name : a.displayName, leader: cur?.leader ?? false });
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }, [roster, existing]);

  // D-JRN-01 / RG-JRN-06 / RG-JRN-08 : non archivées + déjà présentes (instantané prioritaire) ; D-HL-22 : personnes
  // créées sur ce téléphone (`l-…`, « en attente ») et celles ajoutées depuis ce formulaire.
  const guestOptions: GuestOption[] = useMemo(() => {
    const byId = new Map<string, GuestOption>();
    if (unitId) {
      for (const g of guestChoices(guestsRes.data, local, unitId)) byId.set(g.guestId, g);
    }
    for (const g of existing?.guests ?? []) {
      byId.set(g.guestId, { guestId: g.guestId, name: g.displayName, kind: g.kind, pending: isLocalRef(g.guestId) });
    }
    for (const g of addedGuests) {
      const id = resolveGuestRef(g.guestId);
      if (!byId.has(id)) byId.set(id, { ...g, guestId: id, pending: isLocalRef(id) });
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }, [guestsRes.data, local, unitId, existing, addedGuests]);
  // D-HL-22 (JP 07/12) : une personne cochée sous `l-{clientId}` et acceptée entre-temps reste cochée, sous l'id du
  // serveur (état dérivé, sans effet ; converge en un rendu).
  const resolvedGuestIds = [...guestIds].map(resolveGuestRef);
  if (resolvedGuestIds.some((id, i) => id !== [...guestIds][i])) setGuestIds(new Set(resolvedGuestIds));
  const checkedGuests = guestOptions.filter((g) => guestIds.has(g.guestId));
  const invitedChecked = checkedGuests.filter((g) => g.kind === 'INVITE').length;

  // Modules proposés : actifs + (en modification) celui du CR s'il a été désactivé depuis.
  const moduleOptions: TeachingModule[] = useMemo(() => {
    if (!existing?.moduleId || modules.some((m) => m.id === existing.moduleId)) return modules;
    return [
      ...modules,
      {
        id: existing.moduleId,
        name: existing.moduleName ?? '',
        bookTitle: existing.bookTitle ?? '',
        orderIndex: Number.MAX_SAFE_INTEGER,
        parts: partsOf(existing.chapters),
        chapters: existing.chapters,
      },
    ];
  }, [modules, existing]);

  const dateKey = toLocalDate(date);

  // D-ETU-30 — sélection pré-cochée d'après une séance d'étude (null : aucune). Tant que la
  // sélection lui est identique, le dirigeant n'a « rien coché » : un changement de date la remplace.
  // D-HL-16 (JP 07/12) : séances lues dans le paquet hors ligne de l'Étude (état téléchargé + séances pilotées sur ce
  // téléphone), jamais le réseau ; rien trouvé → aucune suggestion (jamais bloquant).
  const [suggested, setSuggested] = useState<{ moduleId: string; chapterId: string } | null>(null);
  const studyPkg = useStudyPackage();
  const studyLocal = useStudyLocal();
  const suggestion = useMemo(() => {
    if (isEdit || !hasStudy || !unitId || modules.length === 0) return null;
    const a = studyPkg.ownerId === ownerId ? stateAssembly(studyPkg.state, unitId) : null;
    const serverSessions: StudySessionSummary[] = [
      ...(a?.currentSession ? [a.currentSession] : []),
      ...(a?.recentSessions ?? []),
      ...(a?.unconfirmedSessions ?? []),
    ];
    // RG-HIS-22 (D-HIS-01, JP 30/11) : une séance saisie dans l'historique n'est jamais proposée.
    const candidates = [
      ...serverSessions
        .filter((x) => !(x.historical ?? false))
        .map((x) => ({
          day: x.meetingDate ?? toLocalDate(new Date(x.openedAt)),
          at: x.openedAt,
          moduleId: x.moduleId as string | null,
          chapterId: x.chapterId,
        })),
      ...(studyLocal.ownerId === ownerId ? studyLocal.pilots : [])
        .filter((p) => p.unitId === unitId && !p.rejected)
        .map((p) => ({ day: p.meetingDate, at: p.openedAt, moduleId: null as string | null, chapterId: p.chapterId })),
    ];
    // La plus récente du jour dont le chapitre est au catalogue actif.
    const hit = candidates
      .filter((x) => x.day === dateKey)
      .sort((x, y) => y.at.localeCompare(x.at))
      .map((x) => {
        const mod = modules.find((m) => (x.moduleId ? m.id === x.moduleId : true) && m.chapters.some((c) => c.id === x.chapterId));
        return mod ? { moduleId: mod.id, chapterId: x.chapterId } : null;
      })
      .find((x) => !!x);
    return hit ?? null;
  }, [isEdit, hasStudy, unitId, modules, studyPkg, studyLocal, ownerId, dateKey]);
  const suggestKey = `${dateKey}|${suggestion?.moduleId ?? ''}|${suggestion?.chapterId ?? ''}`;
  const [appliedSuggestion, setAppliedSuggestion] = useState<string | null>(null);
  if (!isEdit && hasStudy && !!unitId && modules.length > 0 && appliedSuggestion !== suggestKey) {
    setAppliedSuggestion(suggestKey);
    // « Rien coché » : sélection vide, ou identique à la suggestion encore intacte.
    const untouched =
      chapterIds.size === 0 ||
      (!!suggested &&
        moduleId === suggested.moduleId &&
        chapterIds.size === 1 &&
        chapterIds.has(suggested.chapterId));
    if (untouched) {
      if (suggestion) {
        setModuleId(suggestion.moduleId);
        setChapterIds(new Set([suggestion.chapterId]));
        setSuggested(suggestion);
      } else if (suggested) {
        // Nouvelle date sans séance : la suggestion précédente, intacte, ne vaut plus.
        setModuleId(null);
        setChapterIds(new Set());
        setSuggested(null);
      }
    }
  }

  const suggestionShown =
    !!suggested && moduleId === suggested.moduleId && chapterIds.has(suggested.chapterId);

  const selectedModule = moduleOptions.find((m) => m.id === moduleId) ?? null;
  const sortedChapters = useMemo(
    () => [...(selectedModule?.chapters ?? [])].sort((a, b) => a.orderIndex - b.orderIndex),
    [selectedModule],
  );

  const reportInput: MeetingReportInput = useMemo(
    () => ({
      meetingDate: toLocalDate(date),
      unitName,
      // D-JRN-05 (JP 30/11) : les FRERE sans l'application avec les comptes, les invités à part.
      attendeeNames: [
        ...people.filter((p) => attendeeIds.has(p.userId)).map((p) => p.name),
        ...guestOptions.filter((g) => guestIds.has(g.guestId) && g.kind === 'FRERE').map((g) => g.name),
      ],
      invitedNames: guestOptions.filter((g) => guestIds.has(g.guestId) && g.kind === 'INVITE').map((g) => g.name),
      breadBreaking,
      bookTitle: selectedModule ? selectedModule.bookTitle || selectedModule.name : null,
      chapters: sortedChapters.filter((c) => chapterIds.has(c.id)),
      // D-JRN-10 : les sujets de prière ne sont jamais passés au texte copiable.
      notes,
    }),
    [date, unitName, people, attendeeIds, guestOptions, guestIds, breadBreaking, selectedModule, sortedChapters, chapterIds, notes],
  );

  const toggle = (set: Set<string>, id: string): Set<string> => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };

  const allChecked = people.length > 0 && people.every((p) => attendeeIds.has(p.userId));

  const onPickModule = (id: string | null) => {
    if (id === moduleId) return;
    setModuleId(id);
    setChapterIds(new Set()); // RG-ASM-03 : chapitres d'un seul module
  };

  /** D-HL-16 (JP 07/12) : enregistré sur le téléphone puis mis en file — l'écran n'attend jamais le serveur. */
  const onSave = async () => {
    if (!unitId) return;
    setSaving(true);
    try {
      const checked = checkedGuests;
      const clientId = await saveLocalMeeting({
        localClientId: editLm?.clientId ?? null,
        serverId: editServerId,
        unitId,
        unitName,
        state: {
          meetingDate: toLocalDate(date),
          breadBreaking,
          attendeeIds: [...attendeeIds],
          moduleId: chapterIds.size > 0 ? moduleId : null,
          chapterIds: sortedChapters.filter((c) => chapterIds.has(c.id)).map((c) => c.id),
          // RG-JRN-10 (JP 30/11) : toujours envoyés — `[]` / `""` vident.
          guestRefs: checked.map((g) => g.guestId),
          notes,
          // Garde-fou : sujets non lus (prayerTopicsVisible faux) → non envoyés = inchangés, jamais effacés.
          prayerTopics: prayerVisible ? prayerTopics : null,
        },
        baseUpdatedAt:
          filledBase !== undefined ? filledBase : serverDetail ? meetingStamp(serverDetail) : null,
        prayerTopicsVisible: prayerVisible,
        guestLabels: Object.fromEntries(checked.map((g) => [g.guestId, { name: g.name, kind: g.kind }])),
        attendeeNames: Object.fromEntries(
          people.filter((p) => attendeeIds.has(p.userId)).map((p) => [p.userId, p.name]),
        ),
      });
      if (!clientId) {
        notify(t('common.appName'), t('errors.saveFailed'));
        return;
      }
      if (isEdit) {
        router.back();
      } else {
        // Arrivée sur le CR enregistré (sur le téléphone) : c'est là qu'on le copie ou le partage.
        router.replace(`/(tabs)/assembly/meeting/l-${clientId}` as Href);
      }
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <ScreenShell>
        <View style={{ marginTop: 60, alignItems: 'center' }}>
          <ActivityIndicator color={colors.moss} />
        </View>
      </ScreenShell>
    );
  }

  if (locked) {
    return (
      <ScreenShell>
        <View style={styles.headerRow}>
          <Pressable onPress={() => router.back()} hitSlop={10}>
            <Ionicons name="chevron-back" size={22} color={colors.ink2} />
          </Pressable>
        </View>
        <Text style={styles.title}>
          {isEdit ? t('assemblyLife.form.titleEdit') : t('assemblyLife.form.titleNew')}
        </Text>
        {!!unitName && <Text style={styles.subtitle}>{unitName}</Text>}
        <CalebAssemblyLock />
      </ScreenShell>
    );
  }

  return (
    <ScreenShell>
      <View style={styles.headerRow}>
        <Pressable onPress={() => router.back()} hitSlop={10}>
          <Ionicons name="chevron-back" size={22} color={colors.ink2} />
        </Pressable>
      </View>
      <Text style={styles.title}>
        {isEdit ? t('assemblyLife.form.titleEdit') : t('assemblyLife.form.titleNew')}
      </Text>
      {!!unitName && <Text style={styles.subtitle}>{unitName}</Text>}

      {loadError && (
        <ErrorBanner
          message={
            (detailRes.error as { response?: { status?: number } } | null)?.response?.status === 404
              ? t('assemblyLife.detail.notFound')
              : net.online
                ? t('assemblyLife.loadFailed')
                : t('offline.banner.noData')
          }
          onRetry={retry}
        />
      )}

      {/* Date */}
      <Card style={styles.card}>
        <Label style={{ marginBottom: 10 }}>{t('assemblyLife.form.date')}</Label>
        <Pressable style={styles.dateBtn} onPress={() => setDateOpen(true)}>
          <Ionicons name="calendar-outline" size={18} color={colors.mossSoft} />
          <Text style={styles.dateText}>{fmtIsoDay(toLocalDate(date), t)}</Text>
          <Ionicons name="chevron-down" size={16} color={colors.ink3} />
        </Pressable>
        {!!stoppedOn && toLocalDate(date) > stoppedOn && (
          <Text style={[styles.hint, { color: colors.clay, marginTop: 8 }]}>
            {t(unitRow?.status === 'FERMEE' ? 'offline.closedOn.closed' : 'offline.closedOn.inactive', {
              date: isoDayToText(stoppedOn),
            })}
          </Text>
        )}
      </Card>

      {/* Présents */}
      <Card style={styles.card}>
        <View style={styles.cardHead}>
          <Label>
            {t('assemblyLife.form.attendees')} · {attendeeIds.size + checkedGuests.length}
            {invitedChecked > 0 ? ` · ${t('assemblyLife.invitedSuffix', { count: invitedChecked })}` : ''}
          </Label>
          {people.length > 0 && (
            <Pressable
              hitSlop={8}
              onPress={() =>
                setAttendeeIds(allChecked ? new Set() : new Set(people.map((p) => p.userId)))
              }
            >
              <Text style={styles.link}>
                {allChecked ? t('assemblyLife.form.uncheckAll') : t('assemblyLife.form.checkAll')}
              </Text>
            </Pressable>
          )}
        </View>
        {people.length === 0 ? (
          <Text style={styles.hint}>{t('assemblyLife.form.rosterEmpty')}</Text>
        ) : (
          people.map((p) => {
            const on = attendeeIds.has(p.userId);
            return (
              <Pressable
                key={p.userId}
                style={styles.personRow}
                onPress={() => setAttendeeIds((s) => toggle(s, p.userId))}
              >
                <Ionicons
                  name={on ? 'checkbox' : 'square-outline'}
                  size={20}
                  color={on ? colors.moss : colors.ink3}
                />
                <Text style={styles.personName} numberOfLines={1}>
                  {p.name}
                </Text>
                {p.leader && <Text style={styles.leaderTag}>{t('assemblyLife.form.leaderTag')}</Text>}
              </Pressable>
            );
          })
        )}

        {/* D-JRN-01 / D-JRN-03 (JP 30/11) : personnes sans l'application. */}
        <Text style={styles.subHeading}>{t('assemblyLife.guests.sectionTitle')}</Text>
        {guestOptions.map((g) => {
          const on = guestIds.has(g.guestId);
          return (
            <Pressable
              key={g.guestId}
              style={styles.personRow}
              onPress={() => setGuestIds((s) => toggle(s, g.guestId))}
            >
              <Ionicons name={on ? 'checkbox' : 'square-outline'} size={20} color={on ? colors.moss : colors.ink3} />
              <Text style={styles.personName} numberOfLines={1}>
                {g.name}
                {/* D-HL-22 (JP 07/12) : personne créée sur ce téléphone, pas encore acceptée. */}
                {g.pending ? <Text style={styles.pendingSuffix}> {t('offline.assembly.guestPending')}</Text> : null}
              </Text>
              <GuestKindBadge kind={g.kind} />
            </Pressable>
          );
        })}
        {!!unitId && (
          <Pressable style={styles.addGuest} hitSlop={6} onPress={() => setGuestEditorOpen(true)}>
            <Ionicons name="add-circle-outline" size={18} color={colors.moss} />
            <Text style={styles.link}>{t('assemblyLife.guests.add')}</Text>
          </Pressable>
        )}
      </Card>

      {/* Fraction de pain */}
      <Card style={styles.card}>
        <Pressable style={styles.switchRow} onPress={() => setBreadBreaking((v) => !v)}>
          <Text style={styles.switchLabel}>{t('assemblyLife.breadBreaking')}</Text>
          <Switch
            value={breadBreaking}
            onValueChange={setBreadBreaking}
            trackColor={{ true: colors.moss, false: colors.hairStrong }}
            thumbColor={colors.paper2}
          />
        </Pressable>
      </Card>

      {/* Lecture */}
      <Card style={styles.card}>
        <Label style={{ marginBottom: 10 }}>{t('assemblyLife.form.reading')}</Label>
        {moduleOptions.length === 0 ? (
          <Text style={styles.hint}>{t('assemblyLife.form.noModulesHint')}</Text>
        ) : (
          <View style={styles.chipWrap}>
            <Chip
              label={t('assemblyLife.form.noModule')}
              selected={!moduleId}
              onPress={() => onPickModule(null)}
            />
            {moduleOptions.map((m) => (
              <Chip
                key={m.id}
                label={m.bookTitle || m.name}
                selected={moduleId === m.id}
                onPress={() => onPickModule(m.id)}
              />
            ))}
          </View>
        )}
        {selectedModule && (
          <>
            <Label style={{ marginTop: 16, marginBottom: 10 }}>{t('assemblyLife.form.chapters')}</Label>
            {/* JP 24/09 — module à parties : chapitres (numérotés à partir de 1 dans chaque
                partie) regroupés sous leur partie. */}
            {(selectedModule.parts.length > 0
              ? [...selectedModule.parts]
                  .sort((a, b) => a.orderIndex - b.orderIndex)
                  .map((part) => ({ part, chapters: sortedChapters.filter((c) => c.partId === part.id) }))
              : [{ part: null, chapters: sortedChapters }]
            ).map(({ part, chapters }) => (
              <View key={part?.id ?? 'all'} style={part ? { marginBottom: 12 } : undefined}>
                {part && (
                  <Text style={styles.partHeading}>
                    {t('assemblyLife.form.partHeading', { n: part.number })}
                    {part.title ? ` · ${part.title}` : ''}
                  </Text>
                )}
                <View style={styles.chapterGrid}>
                  {chapters.map((c) => {
                    const on = chapterIds.has(c.id);
                    const read = readIds.has(c.id);
                    return (
                      <Pressable
                        key={c.id}
                        onPress={() => setChapterIds((s) => toggle(s, c.id))}
                        style={[styles.chapterCell, on && styles.chapterCellOn]}
                      >
                        <Text style={[styles.chapterText, on && styles.chapterTextOn]}>{c.number}</Text>
                        {read && <View style={[styles.readDot, on && styles.readDotOn]} />}
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ))}
            <Text style={[styles.hint, { marginTop: 10 }]}>{t('assemblyLife.form.alreadyReadHint')}</Text>
            {suggestionShown && (
              <Text style={[styles.hint, { marginTop: 6 }]}>{t('assemblyLife.form.studySuggestionHint')}</Text>
            )}
          </>
        )}
      </Card>

      {/* D-JRN-08 (JP 30/11) : ce que nous avons fait en plus. */}
      <Card style={styles.card}>
        <Label style={{ marginBottom: 10 }}>{t('assemblyLife.form.notes')}</Label>
        <Field
          value={notes}
          onChangeText={setNotes}
          placeholder={t('assemblyLife.form.notesPlaceholder')}
          multiline
          maxLength={TEXT_MAX}
          style={styles.textArea}
        />
        <Text style={styles.counter}>{t('assemblyLife.form.charCount', { n: notes.length })}</Text>
      </Card>

      {/* D-JRN-09 (JP 30/11) : sujets de prière, CONFIDENTIELS (dirigeants + présents). */}
      {prayerVisible && (
      <Card style={styles.card}>
        <Label style={{ marginBottom: 10 }}>{t('assemblyLife.form.prayerTopics')}</Label>
        <Field
          value={prayerTopics}
          onChangeText={setPrayerTopics}
          multiline
          maxLength={TEXT_MAX}
          style={styles.textArea}
        />
        <Text style={styles.counter}>{t('assemblyLife.form.charCount', { n: prayerTopics.length })}</Text>
        <View style={styles.lockHint}>
          <Ionicons name="lock-closed-outline" size={14} color={colors.ink3} />
          <Text style={[styles.hint, { flex: 1 }]}>{t('assemblyLife.form.prayerTopicsHint')}</Text>
        </View>
      </Card>
      )}

      <MeetingReportCard input={reportInput} />

      <Button
        label={t('assemblyLife.form.save')}
        onPress={onSave}
        loading={saving}
        disabled={!unitId || !!loadError}
        fullWidth
        height={52}
        style={{ marginTop: 18 }}
      />

      <DatePickerModal
        visible={dateOpen}
        value={date}
        onClose={() => setDateOpen(false)}
        onChange={(d) => {
          setDate(d);
          setDateOpen(false);
        }}
        title={t('assemblyLife.form.date')}
        hint={t('assemblyLife.form.pickDateHint')}
      />

      {!!unitId && (
        <AssemblyGuestEditor
          visible={guestEditorOpen}
          unitId={unitId}
          guest={null}
          knownGuests={guestOptions.map((g) => ({ id: g.guestId, displayName: g.name, kind: g.kind, pending: g.pending }))}
          onClose={() => setGuestEditorOpen(false)}
          onSavedLocal={(g: SavedGuest) => {
            // D-JRN-03 : la personne créée arrive cochée (fiche persistante, même sans enregistrer le CR) ;
            // D-HL-22 (JP 07/12) : créée sur le téléphone (`l-…`), envoyée par la file avant le CR.
            setGuestEditorOpen(false);
            setAddedGuests((list) => [
              ...list.filter((x) => x.guestId !== g.id),
              { guestId: g.id, name: g.displayName, kind: g.kind, pending: g.pending },
            ]);
            setGuestIds((s) => new Set(s).add(g.id));
          }}
        />
      )}
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center' },
  title: { fontFamily: fonts.serif, fontSize: 26, color: colors.ink, letterSpacing: -0.4, marginTop: 8 },
  subtitle: { fontFamily: fonts.sans, fontSize: 13, color: colors.ink3, marginTop: 4 },
  card: { marginTop: 14, paddingHorizontal: 16, paddingVertical: 16 },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  link: { fontFamily: fonts.sans, fontSize: 12.5, fontWeight: '600', color: colors.moss },
  hint: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, lineHeight: 18 },
  dateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.paper2,
    borderColor: colors.hair,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  dateText: { flex: 1, fontFamily: fonts.sans, fontSize: 15, color: colors.ink },
  personRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9 },
  subHeading: { fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.ink2, marginTop: 14, marginBottom: 2 },
  addGuest: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 10 },
  textArea: { minHeight: 96, textAlignVertical: 'top' },
  counter: { fontFamily: fonts.mono, fontSize: 11, color: colors.ink3, textAlign: 'right', marginTop: 6 },
  lockHint: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 8 },
  personName: { flex: 1, fontFamily: fonts.sans, fontSize: 14.5, color: colors.ink },
  pendingSuffix: { fontFamily: fonts.sans, fontSize: 12, color: colors.ink3 },
  leaderTag: {
    fontFamily: fonts.sans,
    fontSize: 10.5,
    fontWeight: '700',
    color: colors.earthDeep,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  switchLabel: { fontFamily: fonts.sans, fontSize: 14.5, fontWeight: '600', color: colors.ink },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chapterGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  partHeading: { fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.ink2, marginBottom: 8 },
  chapterCell: {
    width: 44,
    height: 44,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.mossTint,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  chapterCellOn: { backgroundColor: colors.moss, borderColor: colors.mossDeep },
  chapterText: { fontFamily: fonts.mono, fontSize: 14, color: colors.ink2 },
  chapterTextOn: { color: colors.white },
  readDot: {
    position: 'absolute',
    top: 5,
    right: 5,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.earth,
  },
  readDotOn: { backgroundColor: colors.white },
});
