import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator, KeyboardAvoidingView, Platform } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '@/components/ScreenShell';
import Card from '@/components/Card';
import Chip from '@/components/Chip';
import Label from '@/components/Label';
import Button from '@/components/Button';
import Field from '@/components/Field';
import ErrorBanner from '@/components/ErrorBanner';
import CalebAssemblyLock from '@/components/CalebAssemblyLock';
import AssemblyGuestEditor, { GuestKindBadge } from '@/components/AssemblyGuestEditor';
import { DatePickerModal } from '@/components/DeclarationForm';
import { StudyLanguagePill } from '@/components/StudyQuestionList';
import { colors, fonts, radii } from '@/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import {
  getStudyCatalog,
  getStudyHistoryPeople,
  recordStudyHistory,
  studyErrorCode,
  studyErrorMessage,
  type AssemblyGuest,
  type AssemblyGuestKind,
  type StudyHistoryLesson,
  type StudyHistoryPeople,
  type StudyLesson,
  type StudyUnitForAssembly,
} from '@/services/assemblyApi';
import { hierarchyAccessDenied } from '@/services/entitlementsApi';
import { useEntitlementsChanged } from '@/hooks/useEntitlementsChanged';
import { READ_TIMEOUT_MS, isTransportFailure } from '@/services/offline/network';
import { fmtPoints, toLocalDate } from '@/utils/format';
import { fmtIsoDay } from '@/utils/meetingReport';
import { goBack } from '@/utils/navigation';

/**
 * Message de Bertoua — SAISIR MON HISTORIQUE (lot HIS, JP 30/11, contrat
 * `30_11_2026/04_Contrat_Bertoua_Historique.md` §6.2), ouvert depuis l'accueil Bertoua du dirigeant
 * (`app/study/index`, assemblée choisie, lot BER) avec `?unitId=&lang=`.
 *
 * <ul>
 *   <li>D-HIS-01 (JP 30/11) : chaque leçon cochée devient, côté serveur, une séance « historique »
 *       TERMINEE couvrant toute la leçon, avec une copie PAPIER (note seule) par personne notée —
 *       avancement, leçons faites, prérequis et progression suivent sans autre règle ;</li>
 *   <li>D-HIS-02 : note facultative, sur le barème de TOUTE la leçon (`StudyLesson.maxScore`,
 *       « / N ») ; vide = absent (aucune copie) ;</li>
 *   <li>D-HIS-03 : une date pour tout le lot, modifiable leçon par leçon (jamais future ;
 *       borne basse 01/01/2000, RG-HIS-05) ;</li>
 *   <li>D-HIS-04 : personnes notables = comptes répondants + personnes sans l'application non
 *       archivées (`GET /units/{id}/history/people`) ; ajout d'une personne par l'éditeur du lot JRN
 *       (`AssemblyGuestEditor`), masqué sans le module ASSEMBLY ;</li>
 *   <li>D-HIS-05 : écriture de PILOTAGE — 403 enrichi HIERARCHIE_SUIVI → `CalebAssemblyLock`
 *       (`study.lock.pilotCaleb`) à la place du contenu, jamais un toast ; aucun prix, bouton de
 *       paiement ni champ de code (D-ABO-13) ;</li>
 *   <li>D-HIS-06 : trois étapes (module + leçons + date → notes → enregistrer en UN appel), puis
 *       « C'est fait » avec « Saisir un autre module » ;</li>
 *   <li>D-HIS-07 / RG-HIS-14 : le prérequis n'est pas bloquant ici (`locked` du catalogue ignoré) ;
 *       une leçon déjà faite est cochée et grisée ; refus serveur STUDY_HISTORY_LESSON_ALREADY_DONE →
 *       relecture du catalogue et retour à l'étape 1 (le 422 ne porte pas de `details`).</li>
 * </ul>
 * Pas de react-query : useState + useFocusEffect (pattern local).
 */
export default function StudyHistoryScreen() {
  const params = useLocalSearchParams<{ unitId?: string; lang?: string }>();
  const unitId = typeof params.unitId === 'string' ? params.unitId : '';
  const assemblyLanguage = typeof params.lang === 'string' && params.lang ? params.lang : null;
  const { t, language } = useLanguage();
  const { hasAssembly } = useAuth();

  const [catalog, setCatalog] = useState<StudyUnitForAssembly[] | null>(null);
  const [people, setPeople] = useState<StudyHistoryPeople | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // D-HIS-05 (JP 30/11) : 403 HIERARCHIE_SUIVI → verrou Caleb à la place du contenu.
  const [locked, setLocked] = useState(false);

  const [step, setStep] = useState<Step>(1);
  const [moduleId, setModuleId] = useState<string | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  // Revue HIS (30/11) : date du lot NON pré-remplie (null) — « aujourd'hui » par défaut comptait les séances
  // historiques dans le mois en cours des statistiques de ville / hiérarchie (RG-HIS-20). Obligatoire à l'étape 1.
  const [batchDate, setBatchDate] = useState<Date | null>(null);
  // D-HIS-03 (JP 30/11) : date propre à une leçon (sinon celle du lot).
  const [lessonDates, setLessonDates] = useState<Record<string, Date>>({});
  // Notes saisies : chapterId → clé de personne (`u:` compte, `g:` sans l'application) → texte.
  const [scores, setScores] = useState<Record<string, Record<string, string>>>({});
  const [sameForAll, setSameForAll] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  const [datePicker, setDatePicker] = useState<'batch' | string | null>(null);
  const [guestOpen, setGuestOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ lessons: number; scores: number }>({ lessons: 0, scores: 0 });

  const load = useCallback(async () => {
    if (!unitId) return;
    try {
      const opts = { timeout: READ_TIMEOUT_MS };
      const [cat, ppl] = await Promise.all([getStudyCatalog(unitId, opts), getStudyHistoryPeople(unitId, opts)]);
      setCatalog(cat);
      setPeople(ppl);
      setLocked(false);
      setLoadError(null);
      // Défaut (contrat §6.1) : premier module ayant une leçon non faite.
      setModuleId((cur) => (cur && cat.some((u) => u.unit.moduleId === cur) ? cur : firstOpenModule(cat, null)));
      return cat;
    } catch (e: any) {
      if (hierarchyAccessDenied(e)) {
        setLocked(true);
        setLoadError(null);
      } else {
        // RG-HL-30 (JP 07/12, lot OFF-1, §7.10) : en ligne seulement — délai court, « Disponible avec du réseau » plutôt qu'un
        // spinner sans fin ou une erreur technique quand le réseau manque.
        setLoadError(isTransportFailure(e) ? t('offline.onlineOnly') : studyErrorMessage(e, t));
      }
      return null;
    } finally {
      setLoading(false);
    }
  }, [unitId, t]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  // D-ESS-01 (JP 30/11) : droit Caleb ouvert ailleurs → relecture (lève le verrou si le serveur le dit).
  useEntitlementsChanged(() => {
    void load();
  });

  const unit = catalog?.find((u) => u.unit.moduleId === moduleId) ?? null;
  // Leçons cochées, dans l'ordre du catalogue ; une leçon déjà faite n'est jamais envoyée.
  const chosen = useMemo(
    () => (unit ? unit.unit.lessons.filter((l) => checked.includes(l.chapterId) && !unit.doneChapterIds.includes(l.chapterId)) : []),
    [unit, checked],
  );
  const members = people?.members ?? [];
  const guests = people?.guests ?? [];
  const dateOf = (chapterId: string): Date | null => lessonDates[chapterId] ?? batchDate;
  // Étapes 2 et 3 : la date du lot est déjà saisie (« Suivant » inactif sans elle) ; repli défensif seulement.
  const dayOf = (chapterId: string): Date => dateOf(chapterId) ?? new Date();

  // Notes valides par leçon (vide = absent) ; null si une note est invalide.
  const parsedOf = (l: StudyLesson): { key: string; score: number }[] | null => {
    const out: { key: string; score: number }[] = [];
    for (const [key, raw] of Object.entries(scores[l.chapterId] ?? {})) {
      if (!raw.trim()) continue;
      const n = parseScore(raw, l.maxScore);
      if (n == null) return null;
      out.push({ key, score: n });
    }
    return out;
  };
  const scoreCount = chosen.reduce((n, l) => n + (parsedOf(l)?.length ?? 0), 0);
  const allScoresValid = chosen.every((l) => parsedOf(l) != null);
  const allDatesValid = batchDate != null && chosen.every((l) => dateOk(dateOf(l.chapterId)));

  const toggle = (chapterId: string) =>
    setChecked((cur) => (cur.includes(chapterId) ? cur.filter((c) => c !== chapterId) : [...cur, chapterId]));

  const pickModule = (id: string) => {
    if (id === moduleId) return;
    setModuleId(id);
    setChecked([]);
  };

  const setScore = (chapterId: string, key: string, value: string) =>
    setScores((cur) => ({ ...cur, [chapterId]: { ...(cur[chapterId] ?? {}), [key]: value } }));

  /** Q7 (choix par défaut, contrat §11) : « Même note pour tous » ÉCRASE les notes déjà saisies. */
  const applyAll = (chapterId: string) => {
    const value = (sameForAll[chapterId] ?? '').trim();
    if (!value) return;
    const row: Record<string, string> = {};
    for (const m of members) row[`u:${m.userId}`] = value;
    for (const g of guests) row[`g:${g.guestId}`] = value;
    setScores((cur) => ({ ...cur, [chapterId]: row }));
  };
  const clearAll = (chapterId: string) => setScores((cur) => ({ ...cur, [chapterId]: {} }));

  const goStep2 = () => {
    setSaveError(null);
    setExpanded(chosen[0]?.chapterId ?? null);
    setStep(2);
  };

  /** D-HIS-06 (JP 30/11) : enregistrement en UN appel atomique (RG-HIS-10). */
  const save = async () => {
    if (saving || chosen.length === 0) return;
    const lessons: StudyHistoryLesson[] = chosen.map((l) => ({
      chapterId: l.chapterId,
      date: toLocalDate(dayOf(l.chapterId)),
      scores: (parsedOf(l) ?? []).map(({ key, score }) =>
        key.startsWith('g:') ? { guestId: key.slice(2), score } : { userId: key.slice(2), score },
      ),
    }));
    setSaving(true);
    setSaveError(null);
    try {
      await recordStudyHistory(unitId, { lessons });
      setSaved({ lessons: lessons.length, scores: lessons.reduce((n, l) => n + l.scores.length, 0) });
      setStep('done');
      void load();
    } catch (e: any) {
      if (hierarchyAccessDenied(e)) {
        setLocked(true);
        return;
      }
      setSaveError(studyErrorMessage(e, t));
      // RG-HIS-04 (JP 30/11) : leçon faite entre-temps — relire le catalogue, revenir à l'étape 1
      // où elle apparaît « Déjà faite » (cochée, grisée, plus envoyée).
      if (studyErrorCode(e) === 'STUDY_HISTORY_LESSON_ALREADY_DONE') {
        await load();
        setStep(1);
      }
    } finally {
      setSaving(false);
    }
  };

  /** « Saisir un autre module » : saisie remise à zéro, module suivant présélectionné. */
  const another = () => {
    setChecked([]);
    setScores({});
    setSameForAll({});
    setLessonDates({});
    setSaveError(null);
    setModuleId((cur) => (catalog ? firstOpenModule(catalog, cur) : cur));
    setStep(1);
  };

  const onGuestSaved = (g: AssemblyGuest) => {
    setGuestOpen(false);
    setPeople((cur) => {
      if (!cur) return cur;
      const others = cur.guests.filter((x) => x.guestId !== g.id);
      const next = [...others, { guestId: g.id, fullName: g.displayName, kind: g.kind as AssemblyGuestKind }];
      next.sort((a, b) => a.fullName.localeCompare(b.fullName, undefined, { sensitivity: 'base' }));
      return { ...cur, guests: next };
    });
  };

  const header = (
    <View style={styles.headerRow}>
      <Pressable
        onPress={() => (step === 2 || step === 3 ? setStep(step === 3 ? 2 : 1) : goBack())}
        hitSlop={10}
        accessibilityLabel={t('common.back')}
      >
        <Ionicons name="chevron-back" size={22} color={colors.ink2} />
      </Pressable>
    </View>
  );

  const lessonLabel = (l: StudyLesson) =>
    l.title ? t('study.lessonTitled', { number: l.number, title: l.title }) : t('study.lesson', { number: l.number });

  let body: React.ReactNode;
  if (loading && !catalog) {
    body = (
      <View style={styles.loadingBox}>
        <ActivityIndicator color={colors.moss} />
      </View>
    );
  } else if (locked) {
    body = <CalebAssemblyLock body={t('study.lock.pilotCaleb')} />;
  } else if (!catalog || !people) {
    body = <ErrorBanner message={loadError ?? t('study.errors.generic')} onRetry={load} />;
  } else if (step === 'done') {
    body = (
      <Card variant="tinted" style={styles.doneCard}>
        <Ionicons name="checkmark-circle" size={34} color={colors.moss} />
        <Text style={styles.doneTitle}>{t('study.backfill.doneTitle')}</Text>
        <Text style={styles.hint}>{t('study.backfill.saved')}</Text>
        <Text style={styles.meta}>{t('study.backfill.counter', { lessons: saved.lessons, scores: saved.scores })}</Text>
        <Button label={t('study.backfill.another')} variant="soft" onPress={another} fullWidth height={46} style={{ marginTop: 14 }} />
        <Button label={t('study.backfill.done')} onPress={() => router.back()} fullWidth height={46} style={{ marginTop: 8 }} />
      </Card>
    );
  } else if (step === 1) {
    const openLessons = unit ? unit.unit.lessons.filter((l) => !unit.doneChapterIds.includes(l.chapterId)) : [];
    body = (
      <>
        <Text style={styles.stepTitle}>{t('study.backfill.step1Title')}</Text>
        <Text style={styles.hint}>{t('study.backfill.step1Hint')}</Text>

        <Label style={styles.blockLabel}>{t('study.backfill.module')}</Label>
        {catalog.length === 0 ? (
          <Text style={styles.muted}>{t('study.home.noCatalog')}</Text>
        ) : (
          <View style={styles.chips}>
            {/* RG-HIS-14 (JP 30/11) : prérequis non bloquant — `locked` ignoré. */}
            {catalog.map((u) => (
              <Chip
                key={u.unit.moduleId}
                label={[u.unit.code, u.unit.name].filter(Boolean).join(' · ')}
                selected={u.unit.moduleId === moduleId}
                onPress={() => pickModule(u.unit.moduleId)}
              />
            ))}
          </View>
        )}

        {unit && (
          <Card style={styles.card}>
            <View style={styles.cardHead}>
              <Text style={[styles.cardTitle, { flex: 1 }]}>{[unit.unit.code, unit.unit.name].filter(Boolean).join(' · ')}</Text>
              {unit.unit.language && assemblyLanguage && unit.unit.language !== assemblyLanguage && (
                <StudyLanguagePill language={unit.unit.language} />
              )}
            </View>
            {openLessons.length > 0 && (
              <Pressable
                onPress={() => setChecked(openLessons.map((l) => l.chapterId))}
                hitSlop={6}
                style={styles.linkRow}
              >
                <Text style={styles.link}>{t('study.backfill.checkAll')}</Text>
              </Pressable>
            )}
            {unit.unit.lessons.map((l) => {
              const done = unit.doneChapterIds.includes(l.chapterId);
              const on = done || checked.includes(l.chapterId);
              const numbers = l.topLevelNumbers ?? [];
              // D-ETU-38 / Q5 : leçon commencée dans une séance réelle — cochable, la saisie la complète.
              const partly = !done && !!l.nextQuestionNumber && numbers.length > 0 && l.nextQuestionNumber !== numbers[0];
              return (
                <Pressable
                  key={l.chapterId}
                  disabled={done}
                  onPress={() => toggle(l.chapterId)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on, disabled: done }}
                  style={({ pressed }) => [styles.lessonRow, { opacity: done ? 0.55 : pressed ? 0.85 : 1 }]}
                >
                  <Ionicons
                    name={on ? 'checkbox' : 'square-outline'}
                    size={22}
                    color={done ? colors.ink3 : on ? colors.moss : colors.ink3}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.lessonTitle}>{lessonLabel(l)}</Text>
                    <Text style={styles.meta}>
                      {[
                        t('study.backfill.outOf', { max: fmtPoints(l.maxScore, language) }),
                        done ? t('study.backfill.alreadyDone') : partly ? t('study.backfill.partlyDone') : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </Card>
        )}

        <Label style={styles.blockLabel}>{t('study.backfill.date')}</Label>
        <Pressable style={styles.dateBtn} onPress={() => setDatePicker('batch')}>
          <Ionicons name="calendar-outline" size={18} color={colors.mossSoft} />
          <Text style={[styles.dateText, !batchDate && { color: colors.ink3 }]}>
            {batchDate ? fmtIsoDay(toLocalDate(batchDate), t) : t('study.backfill.date')}
          </Text>
          <Ionicons name="chevron-down" size={16} color={colors.ink3} />
        </Pressable>
        <Text style={[styles.meta, !!batchDate && !dateOk(batchDate) && styles.invalid]}>
          {batchDate ? t('study.backfill.dateHint') : t('study.backfill.dateRequired')}
        </Text>

        <Button
          label={t('study.backfill.next')}
          onPress={goStep2}
          disabled={chosen.length === 0 || !allDatesValid}
          fullWidth
          height={50}
          style={{ marginTop: 20 }}
        />
      </>
    );
  } else if (step === 2) {
    body = (
      <>
        <Text style={styles.stepTitle}>{t('study.backfill.step2Title')}</Text>
        <Text style={styles.hint}>{t('study.backfill.step2Hint')}</Text>

        {/* D-HIS-04 (JP 30/11) : création par l'éditeur du lot JRN — route du module ASSEMBLY. */}
        {hasAssembly && (
          <Pressable onPress={() => setGuestOpen(true)} style={styles.addGuest} hitSlop={6}>
            <Ionicons name="person-add-outline" size={17} color={colors.moss} />
            <Text style={styles.link}>{t('study.backfill.addGuest')}</Text>
          </Pressable>
        )}
        {members.length === 0 && guests.length === 0 && <Text style={styles.muted}>{t('study.backfill.noPeople')}</Text>}

        {chosen.map((l) => {
          const open = expanded === l.chapterId;
          const row = scores[l.chapterId] ?? {};
          const parsed = parsedOf(l);
          const count = parsed?.length ?? 0;
          const max = fmtPoints(l.maxScore, language);
          const lessonDate = dayOf(l.chapterId);
          return (
            <Card key={l.chapterId} style={styles.card}>
              <Pressable
                onPress={() => setExpanded(open ? null : l.chapterId)}
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                style={styles.cardHead}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardTitle}>{lessonLabel(l)}</Text>
                  <Text style={[styles.meta, parsed == null && styles.invalid]}>
                    {[
                      fmtIsoDay(toLocalDate(lessonDate), t),
                      t('study.backfill.outOf', { max }),
                      t('study.backfill.scoredCount', { count }),
                    ].join(' · ')}
                  </Text>
                </View>
                <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.ink3} />
              </Pressable>
              {open && (
                <View style={{ marginTop: 10, gap: 8 }}>
                  <Label>{t('study.backfill.lessonDate')}</Label>
                  <Pressable style={styles.dateBtn} onPress={() => setDatePicker(l.chapterId)}>
                    <Ionicons name="calendar-outline" size={18} color={colors.mossSoft} />
                    <Text style={styles.dateText}>{fmtIsoDay(toLocalDate(lessonDate), t)}</Text>
                    <Ionicons name="chevron-down" size={16} color={colors.ink3} />
                  </Pressable>

                  <Label style={{ marginTop: 6 }}>{t('study.backfill.sameForAll')}</Label>
                  <View style={styles.sameRow}>
                    <Field
                      value={sameForAll[l.chapterId] ?? ''}
                      onChangeText={(v) => setSameForAll((cur) => ({ ...cur, [l.chapterId]: v }))}
                      keyboardType="decimal-pad"
                      placeholder={t('study.backfill.outOf', { max })}
                      style={styles.scoreInput}
                    />
                    <Button
                      label={t('study.backfill.apply')}
                      variant="soft"
                      height={44}
                      disabled={parseScore(sameForAll[l.chapterId] ?? '', l.maxScore) == null}
                      onPress={() => applyAll(l.chapterId)}
                    />
                    <Button label={t('study.backfill.clear')} variant="ghost" height={44} onPress={() => clearAll(l.chapterId)} />
                  </View>

                  {members.length > 0 && <Text style={styles.subHeading}>{t('study.backfill.members')}</Text>}
                  {members.map((m) => (
                    <ScoreRow
                      key={`u:${m.userId}`}
                      name={m.fullName}
                      value={row[`u:${m.userId}`] ?? ''}
                      max={l.maxScore}
                      onChange={(v) => setScore(l.chapterId, `u:${m.userId}`, v)}
                    />
                  ))}
                  {guests.length > 0 && <Text style={styles.subHeading}>{t('study.backfill.withoutApp')}</Text>}
                  {guests.map((g) => (
                    <ScoreRow
                      key={`g:${g.guestId}`}
                      name={g.fullName}
                      kind={g.kind}
                      value={row[`g:${g.guestId}`] ?? ''}
                      max={l.maxScore}
                      onChange={(v) => setScore(l.chapterId, `g:${g.guestId}`, v)}
                    />
                  ))}
                </View>
              )}
            </Card>
          );
        })}

        <Text style={styles.counter}>{t('study.backfill.counter', { lessons: chosen.length, scores: scoreCount })}</Text>
        <Button
          label={t('study.backfill.next')}
          onPress={() => setStep(3)}
          disabled={!allScoresValid || !allDatesValid}
          fullWidth
          height={50}
          style={{ marginTop: 12 }}
        />
        <Button label={t('study.backfill.back')} variant="ghost" onPress={() => setStep(1)} fullWidth height={44} style={{ marginTop: 8 }} />
      </>
    );
  } else {
    body = (
      <>
        <Text style={styles.stepTitle}>{t('study.backfill.step3Title')}</Text>
        <Card style={styles.card}>
          {chosen.map((l) => (
            <View key={l.chapterId} style={styles.summaryRow}>
              <Ionicons name="checkmark-circle-outline" size={18} color={colors.moss} />
              <Text style={styles.summaryText}>
                {t('study.backfill.summaryLine', {
                  lesson: lessonLabel(l),
                  date: fmtIsoDay(toLocalDate(dayOf(l.chapterId)), t),
                  count: parsedOf(l)?.length ?? 0,
                })}
              </Text>
            </View>
          ))}
        </Card>
        <Text style={styles.counter}>{t('study.backfill.counter', { lessons: chosen.length, scores: scoreCount })}</Text>
        <Button
          label={t('study.backfill.save')}
          onPress={() => void save()}
          loading={saving}
          disabled={chosen.length === 0 || !allScoresValid || !allDatesValid}
          fullWidth
          height={50}
          style={{ marginTop: 12 }}
        />
        <Button label={t('study.backfill.back')} variant="ghost" onPress={() => setStep(2)} disabled={saving} fullWidth height={44} style={{ marginTop: 8 }} />
      </>
    );
  }

  const pickerValue = (datePicker === 'batch' || datePicker == null ? batchDate : dateOf(datePicker)) ?? new Date();

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
      <ScreenShell withTabBar={false} keyboardShouldPersistTaps="handled">
        {header}
        <Text style={styles.kicker}>{t('study.tile.title')}</Text>
        <Text style={styles.title}>{t('study.backfill.title')}</Text>
        {!locked && typeof step === 'number' && catalog && (
          <Text style={styles.stepLabel}>{t('study.backfill.step', { n: step })}</Text>
        )}
        {!!saveError && !locked && <ErrorBanner message={saveError} />}
        {!!loadError && !!catalog && <ErrorBanner message={loadError} onRetry={load} />}
        {body}
      </ScreenShell>

      <DatePickerModal
        visible={datePicker != null}
        value={pickerValue}
        onClose={() => setDatePicker(null)}
        onChange={(d) => {
          if (datePicker === 'batch') {
            // D-HIS-03 (JP 30/11) : la date du lot s'applique aux leçons sans date propre. Revue HIS (30/11) :
            // une date déjà changée sur une leçon est gardée, comme sur le web (E-W3) — une seule règle.
            setBatchDate(d);
          } else if (datePicker) {
            const key = datePicker;
            setLessonDates((cur) => ({ ...cur, [key]: d }));
          }
          setDatePicker(null);
        }}
        title={datePicker === 'batch' ? t('study.backfill.date') : t('study.backfill.lessonDate')}
        hint={t('study.backfill.dateHint')}
      />

      {!!unitId && hasAssembly && (
        <AssemblyGuestEditor
          visible={guestOpen}
          unitId={unitId}
          guest={null}
          onClose={() => setGuestOpen(false)}
          onSaved={onGuestSaved}
          onLocked={() => setLocked(true)}
        />
      )}
    </KeyboardAvoidingView>
  );
}

type Step = 1 | 2 | 3 | 'done';

/** RG-HIS-05 (JP 30/11) : 01/01/2000 ≤ date ≤ aujourd'hui (le calendrier n'offre déjà aucun jour futur). */
function dateOk(d: Date | null): boolean {
  if (!d) return false;
  const key = toLocalDate(d);
  return key >= '2000-01-01' && key <= toLocalDate(new Date());
}

/**
 * RG-HIS-09 (JP 30/11) : 0 ≤ note ≤ barème de la leçon, au plus 2 décimales (virgule acceptée) ; null si invalide.
 * Revue HIS (30/11) : même règle que le web (`parsePts`) — « 1e1 », « 0x5 » ou « 2.345 » sont refusés, pas arrondis.
 */
function parseScore(value: string, max: number): number | null {
  const v = value.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return null;
  const n = Number(v);
  return n <= max ? n : null;
}

/**
 * Module présélectionné : le premier, après `after` (« Saisir un autre module »), qui a une leçon
 * non faite dans l'assemblée ; sinon le premier ayant une leçon non faite ; sinon le premier.
 */
function firstOpenModule(catalog: StudyUnitForAssembly[], after: string | null): string | null {
  const open = (u: StudyUnitForAssembly) => u.unit.lessons.some((l) => !u.doneChapterIds.includes(l.chapterId));
  const from = after ? catalog.findIndex((u) => u.unit.moduleId === after) + 1 : 0;
  const pick = catalog.slice(from).find(open) ?? catalog.find(open) ?? catalog[0];
  return pick?.unit.moduleId ?? null;
}

/** Une ligne « nom — note / N » ; vide = absent (D-HIS-02). */
function ScoreRow({
  name,
  kind,
  value,
  max,
  onChange,
}: {
  name: string;
  kind?: AssemblyGuestKind;
  value: string;
  max: number;
  onChange: (v: string) => void;
}) {
  const { t, language } = useLanguage();
  const invalid = value.trim() !== '' && parseScore(value, max) == null;
  return (
    <View>
      <View style={styles.personRow}>
        <View style={styles.personName}>
          <Text style={styles.personText} numberOfLines={1}>
            {name}
          </Text>
          {kind && <GuestKindBadge kind={kind} />}
        </View>
        <Field
          value={value}
          onChangeText={onChange}
          keyboardType="decimal-pad"
          placeholder="–"
          style={[styles.scoreInput, invalid && styles.scoreInputInvalid]}
        />
        <Text style={styles.outOf}>{t('study.backfill.outOf', { max: fmtPoints(max, language) })}</Text>
      </View>
      {invalid && <Text style={styles.invalidText}>{t('study.backfill.maxHint', { max: fmtPoints(max, language) })}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center' },
  kicker: {
    marginTop: 10,
    fontFamily: fonts.mono,
    fontSize: 11,
    color: colors.clay,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },
  title: { fontFamily: fonts.serif, fontSize: 26, color: colors.ink, letterSpacing: -0.4, marginTop: 4 },
  stepLabel: { marginTop: 6, fontFamily: fonts.mono, fontSize: 11.5, color: colors.moss, letterSpacing: 0.6 },
  stepTitle: { marginTop: 18, fontFamily: fonts.serif, fontSize: 20, color: colors.ink, letterSpacing: -0.2 },
  hint: { marginTop: 4, fontFamily: fonts.sans, fontSize: 13, color: colors.ink2, lineHeight: 19 },
  meta: { fontFamily: fonts.sans, fontSize: 12.5, color: colors.ink3, marginTop: 2 },
  muted: { marginTop: 8, fontFamily: fonts.sans, fontSize: 13, color: colors.ink3 },
  invalid: { color: colors.clay },
  loadingBox: { marginTop: 40, alignItems: 'center' },
  blockLabel: { marginTop: 18, marginBottom: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  card: { marginTop: 14, paddingHorizontal: 16, paddingVertical: 14 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardTitle: { fontFamily: fonts.serif, fontSize: 17, color: colors.ink, letterSpacing: -0.1 },
  linkRow: { marginTop: 8, alignSelf: 'flex-start' },
  link: { fontFamily: fonts.sans, fontSize: 13.5, fontWeight: '600', color: colors.moss },
  lessonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hair,
  },
  lessonTitle: { fontFamily: fonts.sans, fontSize: 14, color: colors.ink },
  dateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.paper2,
    borderColor: colors.hair,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  dateText: { flex: 1, fontFamily: fonts.sans, fontSize: 15, color: colors.ink },
  addGuest: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 10, marginTop: 6 },
  sameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  subHeading: { fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: colors.ink2, marginTop: 10 },
  personRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  personName: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  personText: { flexShrink: 1, fontFamily: fonts.sans, fontSize: 14.5, color: colors.ink },
  scoreInput: { width: 76, textAlign: 'center', paddingVertical: 10, paddingHorizontal: 8 },
  scoreInputInvalid: { borderColor: colors.clay },
  outOf: { minWidth: 44, fontFamily: fonts.mono, fontSize: 12.5, color: colors.ink3 },
  invalidText: { marginTop: 2, fontFamily: fonts.sans, fontSize: 12, color: colors.clay, textAlign: 'right' },
  counter: { marginTop: 14, fontFamily: fonts.mono, fontSize: 12, color: colors.ink3, textAlign: 'right' },
  summaryRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 6 },
  summaryText: { flex: 1, fontFamily: fonts.sans, fontSize: 14, color: colors.ink, lineHeight: 20 },
  doneCard: { marginTop: 20, paddingHorizontal: 20, paddingVertical: 22, alignItems: 'center', gap: 6 },
  doneTitle: { fontFamily: fonts.serif, fontSize: 22, color: colors.ink },
});
