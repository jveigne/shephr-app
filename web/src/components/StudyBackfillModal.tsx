import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Checkbox, Field, Input, Modal, Picker } from './ui';
import { Icon } from './Icon';
import { useToast } from './Toast';
import { AssemblyGuestFormModal } from './AssemblyGuestFormModal';
import { getAccessibleModules } from '../services/authApi';
import { hierarchyAccessDenied } from '../services/entitlementsApi';
import {
  getStudyHistoryPeople,
  recordStudyHistory,
  type AssemblyGuestKind,
  type StudyAssembly,
  type StudyHistoryLesson,
  type StudyLesson,
  type StudyUnitForAssembly,
} from '../services/assemblyApi';
import { formatMeetingDate } from '../utils/meetingReport';

// ---------------------------------------------------------------------------------------------
//  « Saisir mon historique » — lot HIS (JP 30/11, contrat `30_11_2026/04_Contrat_Bertoua_Historique.md`
//  §6.1). D-HIS-01 : pour chaque leçon déjà faite, une séance « historique » TERMINEE créée par le
//  serveur, avec une copie PAPIER (note seule) par personne notée. D-HIS-06 : trois étapes — (1)
//  module + leçons déjà faites + date ; (2) une note « / N » par personne et par leçon ; (3) UN seul
//  appel atomique (`POST /study/units/{id}/history`). D-HIS-02 : note facultative, sur le barème de la
//  leçon (`StudyLesson.maxScore`) — vide = absent. D-HIS-03 : une date pour le lot, modifiable par
//  leçon. D-HIS-04 : comptes répondants + personnes sans l'application (création depuis l'écran).
//  D-HIS-05 : 403 `HIERARCHIE_SUIVI` → `onLocked` (verrou Caleb), jamais un toast. RG-HIS-14 :
//  prérequis non bloquant (`locked` ignoré). Les droits et les contrôles restent ceux du serveur.
// ---------------------------------------------------------------------------------------------

/** RG-HIS-01 (JP 30/11) : au plus 30 leçons par appel. */
const MAX_LESSONS = 30;
/** RG-HIS-05 (JP 30/11) : borne basse de la date d'un lot. */
const MIN_DATE = '2000-01-01';

type Step = 1 | 2 | 3 | 'done';

/** Personne notable : compte (`u:`) ou personne sans l'application (`g:`). */
interface Person {
  key: string;
  userId?: string;
  guestId?: string;
  fullName: string;
  kind?: AssemblyGuestKind;
}

/** Date locale du jour « yyyy-MM-dd ». */
function todayIso(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** RG-HIS-05 : date passée (au plus aujourd'hui), au plus tôt le 01/01/2000. */
const validDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= MIN_DATE && d <= todayIso();

/** Note saisie : nombre ≥ 0 à 2 décimales au plus, virgule acceptée ; null si invalide (comme `Study.tsx`). */
function parsePts(raw: string): number | null {
  const v = raw.trim().replace(',', '.');
  return /^\d+(\.\d{1,2})?$/.test(v) ? Number(v) : null;
}

function fmtPts(n: number, lang: string): string {
  return new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format(n);
}

const errCode = (err: unknown): string | null =>
  (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? null;

const errMsg = (err: unknown, fallback: string) =>
  (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

/** Leçon en partie couverte dans l'assemblée (D-ETU-49 : le serveur reprend après la première question). */
function partlyDone(l: StudyLesson): boolean {
  const first = (l.topLevelNumbers ?? [])[0];
  return !!l.nextQuestionNumber && !!first && l.nextQuestionNumber !== first;
}

/** Première unité (à partir de `fromIndex`, en boucle) ayant une leçon non faite — hors `skip`. */
function firstOpenModule(catalog: StudyUnitForAssembly[], fromIndex = 0, skip?: string): string {
  const n = catalog.length;
  for (let i = 0; i < n; i++) {
    const u = catalog[(fromIndex + i) % n];
    if (u.unit.moduleId === skip) continue;
    if (u.unit.lessons.some((l) => !u.doneChapterIds.includes(l.chapterId))) return u.unit.moduleId;
  }
  return catalog[0]?.unit.moduleId ?? '';
}

export function StudyBackfillModal({
  assembly,
  catalog,
  onClose,
  onLocked,
}: {
  assembly: StudyAssembly;
  /** Catalogue `?unitId=` de l'assemblée (déjà chargé par l'accueil). */
  catalog: StudyUnitForAssembly[];
  onClose: () => void;
  /** D-HIS-05 : 403 `HIERARCHIE_SUIVI` — même chemin que `pilotDenied` (RG-BER-23). */
  onLocked: (canSubscribe: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { push } = useToast();
  const qc = useQueryClient();
  const unitId = assembly.unitId;

  const [step, setStep] = useState<Step>(1);
  const [moduleId, setModuleId] = useState(() => firstOpenModule(catalog));
  const [checked, setChecked] = useState<string[]>([]);
  // Revue HIS (30/11) : date du lot NON pré-remplie — « aujourd'hui » par défaut comptait les séances historiques
  // dans le mois en cours des statistiques de ville / hiérarchie (RG-HIS-20). Saisie obligatoire à l'étape 1.
  const [batchDate, setBatchDate] = useState('');
  /** D-HIS-03 : date propre à une leçon (sinon celle du lot). */
  const [dates, setDates] = useState<Record<string, string>>({});
  /** Notes saisies : chapitre → clé de personne → texte. */
  const [scores, setScores] = useState<Record<string, Record<string, string>>>({});
  const [same, setSame] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [guestForm, setGuestForm] = useState(false);
  const [lastModuleId, setLastModuleId] = useState<string | null>(null);

  const unit = catalog.find((u) => u.unit.moduleId === moduleId) ?? null;
  const lessons = useMemo(() => unit?.unit.lessons ?? [], [unit]);
  // Ordre du catalogue (§6.1).
  const chosen = useMemo(() => lessons.filter((l) => checked.includes(l.chapterId)), [lessons, checked]);
  const isDone = (l: StudyLesson) => !!unit?.doneChapterIds.includes(l.chapterId);

  // D-HIS-04 : personnes notables, lues sur `/study/**` (indépendant du module ASSEMBLY).
  const peopleQ = useQuery({
    queryKey: ['assembly', 'study', 'historyPeople', unitId],
    queryFn: () => getStudyHistoryPeople(unitId),
    retry: (count, err) => !hierarchyAccessDenied(err) && count < 1,
  });
  // §5.2 : la création d'une personne passe par la route ASSEMBLY (lot JRN) — bouton masqué sans le module.
  const modulesQ = useQuery({ queryKey: ['accessible-modules'], queryFn: getAccessibleModules });
  const hasAssembly = (modulesQ.data ?? []).includes('ASSEMBLY');

  const members: Person[] = (peopleQ.data?.members ?? []).map((m) => ({ key: `u:${m.userId}`, userId: m.userId, fullName: m.fullName }));
  const guests: Person[] = (peopleQ.data?.guests ?? []).map((g) => ({
    key: `g:${g.guestId}`,
    guestId: g.guestId,
    fullName: g.fullName,
    kind: g.kind,
  }));
  const people = [...members, ...guests];

  // Un 403 `HIERARCHIE_SUIVI` sur la lecture des personnes : verrou Caleb, modale fermée.
  const peopleDenied = hierarchyAccessDenied(peopleQ.error);
  useEffect(() => {
    if (!peopleDenied) return;
    onClose();
    onLocked(peopleDenied.canSubscribe);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- une fois par refus reçu
  }, [peopleDenied?.moduleCode]);

  const dateOf = (chapterId: string) => dates[chapterId] ?? batchDate;
  const rawOf = (chapterId: string, key: string) => scores[chapterId]?.[key] ?? '';
  /** RG-HIS-09 : vide = absent ; sinon 0 ≤ note ≤ barème de la leçon. */
  const scoreState = (l: StudyLesson, key: string): 'empty' | 'ok' | 'invalid' => {
    const raw = rawOf(l.chapterId, key).trim();
    if (raw === '') return 'empty';
    const n = parsePts(raw);
    return n != null && n <= l.maxScore ? 'ok' : 'invalid';
  };
  const peopleKeys = new Set(people.map((p) => p.key));
  const countScores = (l: StudyLesson) => people.filter((p) => scoreState(l, p.key) === 'ok').length;
  const totalScores = chosen.reduce((sum, l) => sum + countScores(l), 0);
  const anyInvalid = chosen.some((l) => people.some((p) => scoreState(l, p.key) === 'invalid'));
  const datesOk = chosen.every((l) => validDate(dateOf(l.chapterId)));

  const toggle = (chapterId: string, on: boolean) =>
    setChecked((prev) => (on ? (prev.includes(chapterId) ? prev : [...prev, chapterId]) : prev.filter((id) => id !== chapterId)));
  const checkAll = () => setChecked(lessons.filter((l) => !isDone(l)).map((l) => l.chapterId));
  const setScore = (chapterId: string, key: string, value: string) =>
    setScores((prev) => ({ ...prev, [chapterId]: { ...(prev[chapterId] ?? {}), [key]: value } }));
  /** Q7 (JP 30/11, choix par défaut) : « Même note pour tous » ÉCRASE les notes de la leçon. */
  const applySame = (l: StudyLesson) => {
    const v = (same[l.chapterId] ?? '').trim();
    if (v === '') return;
    setScores((prev) => ({ ...prev, [l.chapterId]: Object.fromEntries(people.map((p) => [p.key, v])) }));
  };
  const clearLesson = (chapterId: string) => setScores((prev) => ({ ...prev, [chapterId]: {} }));

  const chooseModule = (id: string) => {
    setModuleId(id);
    setChecked([]);
    setBanner(null);
  };

  const step1Ready = chosen.length > 0 && chosen.length <= MAX_LESSONS && validDate(batchDate);
  const step2Ready = !anyInvalid && datesOk;

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setBanner(null);
    const body: StudyHistoryLesson[] = chosen.map((l) => ({
      chapterId: l.chapterId,
      date: dateOf(l.chapterId),
      scores: people
        .filter((p) => peopleKeys.has(p.key) && scoreState(l, p.key) === 'ok')
        .map((p) => ({
          ...(p.userId ? { userId: p.userId } : { guestId: p.guestId }),
          score: parsePts(rawOf(l.chapterId, p.key)) as number,
        })),
    }));
    try {
      await recordStudyHistory(unitId, { lessons: body });
      push({ kind: 'ok', title: t('assembly.study.backfill.saved') });
      // §6.1 : catalogue, séances, avancement de l'assemblée et `/study/me` — tout l'arbre « study ».
      void qc.invalidateQueries({ queryKey: ['assembly', 'study'] });
      setLastModuleId(moduleId);
      setStep('done');
    } catch (e) {
      const denied = hierarchyAccessDenied(e);
      if (denied) {
        onClose();
        onLocked(denied.canSubscribe);
        return;
      }
      const code = errCode(e);
      const msg =
        e && !(e as { response?: unknown }).response
          ? t('assembly.study.errors.offline')
          : code
            ? t(`assembly.study.errors.${code}`, { defaultValue: errMsg(e, t('common.error')) })
            : errMsg(e, t('common.error'));
      setBanner(msg);
      if (code === 'STUDY_HISTORY_LESSON_ALREADY_DONE') {
        // §5.1.3 : aucun `details` — relire le catalogue et revenir à l'étape 1 (« Déjà faite »).
        void qc.invalidateQueries({ queryKey: ['assembly', 'study', 'catalog', unitId] });
        setChecked([]);
        setStep(1);
      }
    } finally {
      setSaving(false);
    }
  };

  /** « Saisir un autre module » : retour à l'étape 1, module suivant présélectionné. */
  const another = () => {
    const idx = catalog.findIndex((u) => u.unit.moduleId === lastModuleId);
    setModuleId(firstOpenModule(catalog, idx + 1, lastModuleId ?? undefined));
    setChecked([]);
    setDates({});
    setScores({});
    setSame({});
    setBanner(null);
    setStep(1);
  };

  const lessonName = (l: StudyLesson) => [t('assembly.study.lesson', { n: l.number }), l.title].filter(Boolean).join(' — ');
  const muted = { fontSize: 12.5, color: 'var(--ink-500)' } as const;
  const lineStyle = {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '8px 12px',
    borderRadius: 'var(--radius)',
    border: '1px solid var(--line)',
    background: 'var(--ivory-card)',
  } as const;

  const personRow = (l: StudyLesson, p: Person) => {
    const state = scoreState(l, p.key);
    return (
      <div key={p.key} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
        <span style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 500 }}>{p.fullName}</span>
          {p.kind && <Badge tone={p.kind === 'INVITE' ? 'earth' : 'green'}>{t(`assembly.guests.kind${p.kind}`)}</Badge>}
        </span>
        <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Input
              inputMode="decimal"
              aria-label={p.fullName}
              value={rawOf(l.chapterId, p.key)}
              onChange={(e) => setScore(l.chapterId, p.key, e.target.value)}
              style={{ width: 84, borderColor: state === 'invalid' ? 'var(--err)' : undefined }}
            />
            <span style={{ ...muted, whiteSpace: 'nowrap' }}>{t('assembly.study.backfill.outOf', { max: fmtPts(l.maxScore, lang) })}</span>
          </span>
          {state === 'invalid' && (
            <span style={{ color: 'var(--err)', fontSize: 12 }}>{t('assembly.study.backfill.maxHint', { max: fmtPts(l.maxScore, lang) })}</span>
          )}
        </span>
      </div>
    );
  };

  const stepTitle =
    step === 1
      ? t('assembly.study.backfill.step1Title')
      : step === 2
        ? t('assembly.study.backfill.step2Title')
        : step === 3
          ? t('assembly.study.backfill.step3Title')
          : t('assembly.study.backfill.doneTitle');

  const footer =
    step === 'done' ? (
      <>
        <Button variant="ghost" onClick={onClose}>{t('assembly.study.backfill.close')}</Button>
        <Button variant="primary" onClick={another}>{t('assembly.study.backfill.another')}</Button>
      </>
    ) : (
      <>
        {step === 2 && (
          <span style={{ ...muted, marginRight: 'auto' }}>
            {t('assembly.study.backfill.counter', { lessons: chosen.length, scores: totalScores })}
          </span>
        )}
        {step === 1 ? (
          <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        ) : (
          <Button variant="ghost" disabled={saving} onClick={() => setStep(step === 3 ? 2 : 1)}>
            {t('assembly.study.backfill.back')}
          </Button>
        )}
        {step === 1 && (
          <Button variant="primary" disabled={!step1Ready} onClick={() => { setBanner(null); setStep(2); }}>
            {t('assembly.study.backfill.next')}
          </Button>
        )}
        {step === 2 && (
          <Button variant="primary" disabled={!step2Ready || peopleQ.isLoading || peopleQ.isError} onClick={() => setStep(3)}>
            {t('assembly.study.backfill.next')}
          </Button>
        )}
        {step === 3 && (
          <Button variant="primary" disabled={saving || !step2Ready} onClick={() => void save()}>
            {saving ? t('common.saving') : t('assembly.study.backfill.save')}
          </Button>
        )}
      </>
    );

  return (
    <>
      <Modal
        open
        size="lg"
        onClose={onClose}
        title={t('assembly.study.backfill.title')}
        sub={`${assembly.unitName}${step === 'done' ? '' : ` · ${t('assembly.study.backfill.step', { n: step })}`} · ${stepTitle}`}
        footer={footer}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {banner && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '10px 12px', borderRadius: 'var(--radius)', background: 'var(--err-bg)', color: 'var(--err)', fontSize: 13 }}>
              <Icon name="warning" size={15} />
              <span>{banner}</span>
            </div>
          )}

          {step === 1 && (
            <>
              <p style={{ margin: 0, fontSize: 13.5, color: 'var(--ink-600)' }}>{t('assembly.study.backfill.step1Hint')}</p>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <Field label={t('assembly.study.backfill.module')} style={{ flex: '1 1 260px', margin: 0 }}>
                  <Picker
                    value={moduleId}
                    onChange={chooseModule}
                    // RG-HIS-14 : prérequis non bloquant — `locked` ignoré ici.
                    options={catalog.map((u) => ({
                      id: u.unit.moduleId,
                      label: [u.unit.code, u.unit.name].filter(Boolean).join(' · '),
                      sub: u.unit.bookTitle || undefined,
                    }))}
                    placeholder={t('assembly.study.backfill.module')}
                  />
                </Field>
                <Field label={t('assembly.study.backfill.date')} hint={t('assembly.study.backfill.dateHint')} style={{ flex: '0 1 200px', margin: 0 }}>
                  <Input type="date" min={MIN_DATE} max={todayIso()} value={batchDate} onChange={(e) => setBatchDate(e.target.value)} />
                </Field>
              </div>
              {batchDate === '' ? (
                <span style={{ color: 'var(--ink-500)', fontSize: 12.5 }}>{t('assembly.study.backfill.dateRequired')}</span>
              ) : !validDate(batchDate) && (
                <span style={{ color: 'var(--err)', fontSize: 12.5 }}>{t('assembly.study.errors.STUDY_HISTORY_DATE_INVALID')}</span>
              )}
              {unit && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <Button size="sm" variant="ghost" onClick={checkAll}>{t('assembly.study.backfill.checkAll')}</Button>
                  </div>
                  {lessons.map((l) => {
                    const done = isDone(l);
                    const on = done || checked.includes(l.chapterId);
                    return (
                      <div
                        key={l.chapterId}
                        role="presentation"
                        onClick={() => !done && toggle(l.chapterId, !on)}
                        style={{ ...lineStyle, opacity: done ? 0.55 : 1, cursor: done ? 'default' : 'pointer' }}
                      >
                        {/* Le clic remonte à la ligne (une seule bascule). */}
                        <Checkbox checked={on} onChange={() => undefined} />
                        <span style={{ flex: 1, minWidth: 0 }}>
                          <span style={{ display: 'block', fontWeight: 500 }}>{lessonName(l)}</span>
                          <span style={{ display: 'block', ...muted }}>{t('assembly.study.backfill.outOf', { max: fmtPts(l.maxScore, lang) })}</span>
                        </span>
                        {done ? (
                          <Badge tone="ok">{t('assembly.study.backfill.alreadyDone')}</Badge>
                        ) : partlyDone(l) ? (
                          <Badge tone="earth">{t('assembly.study.backfill.partlyDone')}</Badge>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
              {chosen.length > MAX_LESSONS && (
                <span style={{ color: 'var(--err)', fontSize: 12.5 }}>{t('assembly.study.backfill.tooMany', { max: MAX_LESSONS })}</span>
              )}
            </>
          )}

          {step === 2 && (
            <>
              <p style={{ margin: 0, fontSize: 13.5, color: 'var(--ink-600)' }}>{t('assembly.study.backfill.step2Hint')}</p>
              {hasAssembly && (
                <div>
                  <Button size="sm" variant="secondary" iconL={<Icon name="plus" size={14} />} onClick={() => setGuestForm(true)}>
                    {t('assembly.study.backfill.addGuest')}
                  </Button>
                </div>
              )}
              {peopleQ.isLoading ? (
                <p style={{ color: 'var(--ink-500)', margin: 0 }}>{t('common.loading')}</p>
              ) : peopleQ.isError ? (
                <p style={{ color: 'var(--err)', margin: 0, fontSize: 13 }}>{errMsg(peopleQ.error, t('common.error'))}</p>
              ) : (
                chosen.map((l) => {
                  const d = dateOf(l.chapterId);
                  return (
                    <div key={l.chapterId} className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
                        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                          <strong style={{ fontSize: 14 }}>{lessonName(l)}</strong>
                          <div style={muted}>{t('assembly.study.backfill.outOf', { max: fmtPts(l.maxScore, lang) })}</div>
                        </div>
                        <Field label={t('assembly.study.backfill.lessonDate')} style={{ flex: '0 1 180px', margin: 0 }}>
                          <Input
                            type="date"
                            min={MIN_DATE}
                            max={todayIso()}
                            value={d}
                            onChange={(e) => setDates((prev) => ({ ...prev, [l.chapterId]: e.target.value }))}
                            style={{ borderColor: validDate(d) ? undefined : 'var(--err)' }}
                          />
                        </Field>
                      </div>
                      {people.length === 0 ? (
                        <p style={{ ...muted, margin: 0 }}>{t('assembly.study.backfill.noPeople')}</p>
                      ) : (
                        <>
                          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                            <Field label={t('assembly.study.backfill.sameForAll')} style={{ flex: '0 1 160px', margin: 0 }}>
                              <Input
                                inputMode="decimal"
                                value={same[l.chapterId] ?? ''}
                                onChange={(e) => setSame((prev) => ({ ...prev, [l.chapterId]: e.target.value }))}
                              />
                            </Field>
                            <Button size="sm" variant="secondary" disabled={!(same[l.chapterId] ?? '').trim()} onClick={() => applySame(l)}>
                              {t('assembly.study.backfill.apply')}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => clearLesson(l.chapterId)}>
                              {t('assembly.study.backfill.clear')}
                            </Button>
                          </div>
                          {members.length > 0 && (
                            <div>
                              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-600)', textTransform: 'uppercase', letterSpacing: 0.6 }}>
                                {t('assembly.study.backfill.members')}
                              </div>
                              {members.map((p) => personRow(l, p))}
                            </div>
                          )}
                          {guests.length > 0 && (
                            <div>
                              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-600)', textTransform: 'uppercase', letterSpacing: 0.6 }}>
                                {t('assembly.study.backfill.withoutApp')}
                              </div>
                              {guests.map((p) => personRow(l, p))}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </>
          )}

          {step === 3 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {chosen.map((l) => (
                <div key={l.chapterId} style={lineStyle}>
                  <Icon name="check" size={14} />
                  <span style={{ fontSize: 13.5 }}>
                    {t('assembly.study.backfill.summaryLine', {
                      lesson: lessonName(l),
                      date: formatMeetingDate(dateOf(l.chapterId)),
                      count: countScores(l),
                    })}
                  </span>
                </div>
              ))}
            </div>
          )}

          {step === 'done' && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <span style={{ color: 'var(--green-700)', display: 'inline-flex' }}>
                <Icon name="check" size={20} />
              </span>
              <span style={{ fontSize: 14 }}>{t('assembly.study.backfill.saved')}</span>
            </div>
          )}
        </div>
      </Modal>

      {guestForm && (
        <AssemblyGuestFormModal
          unitId={unitId}
          onClose={() => setGuestForm(false)}
          onLocked={(_unit, denied) => {
            setGuestForm(false);
            onClose();
            onLocked(denied.canSubscribe);
          }}
          // D-HIS-04 : la personne créée apparaît dans toutes les cartes de leçon.
          onSaved={() => void qc.invalidateQueries({ queryKey: ['assembly', 'study', 'historyPeople', unitId] })}
        />
      )}
    </>
  );
}
