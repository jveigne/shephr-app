import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import AssemblyGuestEditor, { GuestKindBadge } from '@/components/AssemblyGuestEditor';
import { DatePickerModal } from '@/components/DeclarationForm';
import { colors, fonts, radii } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import {
  assemblyErrorMessage,
  createMeeting,
  getMeeting,
  getRoster,
  getUnitProgress,
  listAssemblyGuests,
  listStudySessions,
  listTeachingModules,
  updateMeeting,
  type AssemblyGuest,
  type AssemblyGuestKind,
  type MeetingDetail,
  type RosterEntry,
  type StudySessionSummary,
  type TeachingChapter,
  type TeachingModule,
  type TeachingPart,
} from '@/services/assemblyApi';
import { hierarchyAccessDenied } from '@/services/entitlementsApi';
import { useEntitlementsChanged } from '@/hooks/useEntitlementsChanged';
import { fmtIsoDay, type MeetingReportInput } from '@/utils/meetingReport';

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
import { parseLocalDate, toLocalDate } from '@/utils/format';
import { notify } from '@/utils/dialogs';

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
}

/** RG-JRN-11 (JP 30/11) : plafond des notes et des sujets de prière (contrôlé aussi par le serveur). */
const TEXT_MAX = 5000;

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
 *   l'offre Caleb — 403 `MODULE_ACCESS_DENIED` / `HIERARCHIE_SUIVI` (chargement ou enregistrement)
 *   → verrou Caleb à la place du formulaire, jamais un toast.
 * - Lot JRN (JP 30/11, contrat `30_11_2026/03` §8.2) : bloc « Personnes sans l'application »
 *   (D-JRN-01 : non archivées + déjà présentes dans ce CR, même archivées — RG-JRN-06 ; instantané du
 *   CR prioritaire, RG-JRN-08), ajout direct (D-JRN-03, la personne arrive cochée), notes (D-JRN-08)
 *   et sujets de prière confidentiels (D-JRN-09). `guestIds`, `notes`, `prayerTopics` sont TOUJOURS
 *   envoyés (`[]` / `""` pour vider — RG-JRN-10). « Tout cocher » ne coche que les membres.
 */
export default function MeetingFormScreen() {
  const { t } = useLanguage();
  const { hasStudy } = useAuth();
  const params = useLocalSearchParams<{ id?: string; unitId?: string; unitName?: string }>();
  const editId = params.id || null;

  const [existing, setExisting] = useState<MeetingDetail | null>(null);
  const [roster, setRoster] = useState<RosterEntry[]>([]);
  const [modules, setModules] = useState<TeachingModule[]>([]);
  const [readIds, setReadIds] = useState<Set<string>>(new Set());

  const [date, setDate] = useState<Date>(() => new Date());
  const [dateOpen, setDateOpen] = useState(false);
  const [attendeeIds, setAttendeeIds] = useState<Set<string>>(new Set());
  const [breadBreaking, setBreadBreaking] = useState(false);
  const [moduleId, setModuleId] = useState<string | null>(null);
  const [chapterIds, setChapterIds] = useState<Set<string>>(new Set());
  // Lot JRN (JP 30/11).
  const [guests, setGuests] = useState<AssemblyGuest[]>([]);
  const [guestIds, setGuestIds] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState('');
  const [prayerTopics, setPrayerTopics] = useState('');
  const [guestEditorOpen, setGuestEditorOpen] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [locked, setLocked] = useState(false);
  // Revue ESS (30/11) : verrou posé par un 403 à l'ENREGISTREMENT (formulaire déjà chargé et modifié) —
  // le déverrouillage ne relit alors pas le CR, pour ne pas écraser la saisie.
  const lockedOnSave = useRef(false);

  // D-ETU-30 — sélection pré-cochée d'après une séance d'étude (null : aucune). Tant que la
  // sélection lui est identique, le dirigeant n'a « rien coché » : un changement de date la remplace.
  const [suggested, setSuggested] = useState<{ moduleId: string; chapterId: string } | null>(null);
  // Séances d'étude de l'assemblée, par année (un appel par année consultée).
  const studySessionsByYear = useRef(new Map<number, Promise<StudySessionSummary[]>>());

  const unitId = existing?.unitId ?? params.unitId ?? null;
  const unitName = existing?.unitName ?? params.unitName ?? '';

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      let detail: MeetingDetail | null = null;
      if (editId) {
        detail = await getMeeting(editId);
        setExisting(detail);
        setDate(parseLocalDate(detail.meetingDate));
        setAttendeeIds(new Set(detail.attendees.map((a) => a.userId)));
        setBreadBreaking(detail.breadBreaking);
        setModuleId(detail.moduleId);
        setChapterIds(new Set(detail.chapters.map((c) => c.id)));
        setGuestIds(new Set(detail.guests.map((g) => g.guestId)));
        setNotes(detail.notes ?? '');
        setPrayerTopics(detail.prayerTopics ?? '');
      }
      const uid = detail?.unitId ?? params.unitId;
      if (!uid) return;
      const [r, m, p, g] = await Promise.all([
        getRoster(uid),
        listTeachingModules(),
        getUnitProgress(uid),
        listAssemblyGuests(uid),
      ]);
      setRoster(r);
      setGuests(g);
      setModules(m);
      setReadIds(new Set(p.modules.flatMap((mp) => mp.readChapterIds)));
    } catch (e: any) {
      if (hierarchyAccessDenied(e)) {
        setLocked(true);
        return;
      }
      setLoadError(e?.response?.data?.message ?? t('assemblyLife.loadFailed'));
    }
  }, [editId, params.unitId, t]);

  useEffect(() => {
    (async () => {
      await load();
      setLoading(false);
    })();
  }, [load]);
  // D-ESS-01 (JP 30/11) : année offerte Caleb activée depuis le verrou → relecture sans relancer l'app.
  useEntitlementsChanged(() => {
    if (!locked) return;
    setLocked(false);
    if (lockedOnSave.current) {
      lockedOnSave.current = false;
      return;
    }
    void load();
  });

  // Roster + présents historiques absents du roster (RG-ASM-07) ; nom instantané prioritaire.
  const people: Person[] = useMemo(() => {
    const byId = new Map<string, Person>();
    for (const r of roster) {
      byId.set(r.userId, { userId: r.userId, name: r.fullName, leader: r.role === 'DIRIGEANT_UNITE' });
    }
    for (const a of existing?.attendees ?? []) {
      const cur = byId.get(a.userId);
      byId.set(a.userId, { userId: a.userId, name: a.displayName, leader: cur?.leader ?? false });
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }, [roster, existing]);

  // D-JRN-01 / RG-JRN-06 / RG-JRN-08 : non archivées + déjà présentes (instantané prioritaire).
  const guestOptions: GuestOption[] = useMemo(() => {
    const byId = new Map<string, GuestOption>();
    for (const g of guests) {
      if (!g.archived) byId.set(g.id, { guestId: g.id, name: g.displayName, kind: g.kind });
    }
    for (const g of existing?.guests ?? []) {
      byId.set(g.guestId, { guestId: g.guestId, name: g.displayName, kind: g.kind });
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }, [guests, existing]);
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
  // Sélection courante, relue au retour de l'appel : le dirigeant a pu cocher entre-temps.
  // Mise à jour dans un effet (pas pendant le rendu), déclaré avant celui de la suggestion qui le lit.
  const selectionRef = useRef({ chapterIds, moduleId, suggested });
  useEffect(() => {
    selectionRef.current = { chapterIds, moduleId, suggested };
  });
  useEffect(() => {
    if (editId || !hasStudy || !unitId || modules.length === 0) return;
    // « Rien coché » : sélection vide, ou identique à la suggestion encore intacte.
    const isUntouched = () => {
      const sel = selectionRef.current;
      return (
        sel.chapterIds.size === 0 ||
        (!!sel.suggested &&
          sel.moduleId === sel.suggested.moduleId &&
          sel.chapterIds.size === 1 &&
          sel.chapterIds.has(sel.suggested.chapterId))
      );
    };
    if (!isUntouched()) return;
    let active = true;
    const local = parseLocalDate(dateKey);
    const year = local.getFullYear();
    // Le serveur range une séance dans son année UTC : un 1er janvier / 31 décembre local peut
    // tomber dans l'année voisine, on la consulte aussi (filtre par date locale ci-dessous).
    const years = [year];
    if (local.getMonth() === 0 && local.getDate() === 1) years.push(year - 1);
    if (local.getMonth() === 11 && local.getDate() === 31) years.push(year + 1);
    const fetchYear = (y: number) => {
      let p = studySessionsByYear.current.get(y);
      if (!p) {
        p = listStudySessions(unitId, y);
        studySessionsByYear.current.set(y, p);
        // Toute erreur : pas de suggestion (avenant 03 §3), et un nouvel essai au prochain changement.
        p.catch(() => studySessionsByYear.current.delete(y));
      }
      return p;
    };
    const pending = Promise.all(years.map(fetchYear)).then((lists) => lists.flat());
    pending
      .then((sessions) => {
        if (!active) return;
        // Coche faite pendant l'appel : le choix du dirigeant prime, aucune suggestion.
        if (!isUntouched()) return;
        const { suggested: current } = selectionRef.current;
        // Séance annulée = supprimée (D-ETU-22) : toute séance listée compte. La plus récente du jour.
        // RG-HIS-22 (D-HIS-01, JP 30/11) : une séance saisie dans l'historique n'est jamais proposée
        // (la date d'un lot d'historique n'est pas une réunion).
        const hit = sessions
          .filter((x) => !(x.historical ?? false) && toLocalDate(new Date(x.openedAt)) === dateKey)
          .sort((a, b) => b.openedAt.localeCompare(a.openedAt))
          .find((x) => modules.some((m) => m.id === x.moduleId && m.chapters.some((c) => c.id === x.chapterId)));
        if (hit) {
          setModuleId(hit.moduleId);
          setChapterIds(new Set([hit.chapterId]));
          setSuggested({ moduleId: hit.moduleId, chapterId: hit.chapterId });
        } else if (current) {
          // Nouvelle date sans séance : la suggestion précédente, intacte, ne vaut plus.
          setModuleId(null);
          setChapterIds(new Set());
          setSuggested(null);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
    // `chapterIds` / `moduleId` / `suggested` volontairement hors dépendances (relus par
    // `selectionRef`) : la suggestion se réévalue au changement de date (ou à l'arrivée du
    // catalogue), pas à chaque coche.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId, hasStudy, unitId, modules, dateKey]);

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

  const onSave = async () => {
    if (!unitId) return;
    const payload = {
      meetingDate: toLocalDate(date),
      breadBreaking,
      attendeeIds: [...attendeeIds],
      moduleId: chapterIds.size > 0 ? moduleId : null,
      chapterIds: sortedChapters.filter((c) => chapterIds.has(c.id)).map((c) => c.id),
      // RG-JRN-10 (JP 30/11) : toujours envoyés — `[]` / `""` vident.
      guestIds: checkedGuests.map((g) => g.guestId),
      notes,
      // Garde-fou : sujets non lus (prayerTopicsVisible faux) → non envoyés = inchangés, jamais effacés.
      ...(existing && !existing.prayerTopicsVisible ? {} : { prayerTopics }),
    };
    setSaving(true);
    try {
      if (existing) {
        await updateMeeting(existing.id, payload);
        router.back();
      } else {
        const created = await createMeeting(unitId, payload);
        // Arrivée sur le CR enregistré : c'est là qu'on le copie ou le partage.
        router.replace(`/(tabs)/assembly/meeting/${created.id}` as Href);
      }
    } catch (e: any) {
      if (hierarchyAccessDenied(e)) {
        lockedOnSave.current = true;
        setLocked(true);
        return;
      }
      notify(t('common.appName'), assemblyErrorMessage(e, t, t('errors.saveFailed')));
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
          {existing ? t('assemblyLife.form.titleEdit') : t('assemblyLife.form.titleNew')}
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
        {existing ? t('assemblyLife.form.titleEdit') : t('assemblyLife.form.titleNew')}
      </Text>
      {!!unitName && <Text style={styles.subtitle}>{unitName}</Text>}

      {!!loadError && <ErrorBanner message={loadError} onRetry={load} />}

      {/* Date */}
      <Card style={styles.card}>
        <Label style={{ marginBottom: 10 }}>{t('assemblyLife.form.date')}</Label>
        <Pressable style={styles.dateBtn} onPress={() => setDateOpen(true)}>
          <Ionicons name="calendar-outline" size={18} color={colors.mossSoft} />
          <Text style={styles.dateText}>{fmtIsoDay(toLocalDate(date), t)}</Text>
          <Ionicons name="chevron-down" size={16} color={colors.ink3} />
        </Pressable>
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
      {(!existing || existing.prayerTopicsVisible) && (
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
          onClose={() => setGuestEditorOpen(false)}
          onSaved={(g) => {
            // D-JRN-03 : la personne créée arrive cochée (fiche persistante, même sans enregistrer le CR).
            setGuestEditorOpen(false);
            setGuests((list) => [...list.filter((x) => x.id !== g.id), g]);
            setGuestIds((s) => new Set(s).add(g.id));
          }}
          onLocked={() => {
            // Saisie en cours : le déverrouillage ne relit pas le CR (comme un 403 à l'enregistrement).
            lockedOnSave.current = true;
            setLocked(true);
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
