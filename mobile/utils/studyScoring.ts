import type { StudyQuestionType, StudyQuestionView, StudyVerdict } from '@/services/assemblyApi';

/**
 * D-HL-03 (JP 07/12, chantier « hors-ligne total », lot OFF-1, contrat 07_12_2026/02 §9) — NOTE PROVISOIRE d'une
 * copie faite sans réseau, calculée sur le téléphone par le MÊME algorithme que le serveur, puis remplacée par la
 * note du serveur après la synchronisation (RG-HL-38).
 *
 * <p>Portage FIDÈLE des statiques de `com.excellence.back.assembly.StudyServiceImpl` (§ « Calculs ») : `correct`,
 * `autoPoints`, `exactPoints`, `choicePoints`, `verdictPoints`, `score`, `maxScore`, `answered`, `normalize`,
 * `topOrder`, `rangeOf`. Le serveur compte en `BigDecimal` à 2 décimales (HALF_UP) ; ici TOUT se fait en CENTIMES
 * ENTIERS (les points du serveur sont `NUMERIC(6,2)`, donc exacts en centimes) et le seul arrondi, la division du
 * barème d'un choix multiple (RG-ETU-06) ou d'un « À préciser » (RG-ETU-07), est un half-up ENTIER
 * ({@link roundHalfUpDiv}) — jamais de `Math.round` sur un quotient flottant.
 *
 * <p>Ce fichier ne sert QU'À l'affichage « provisoire » : le serveur recalcule toujours la note (RG-HL-20). Un écart
 * entre les deux est un bogue du portage : les cas de référence S1..S18 (§9.4) sont rejoués ici
 * ({@link selfCheckStudyScoring}, en `__DEV__`) et côté serveur (`StudyOfflineScoringParityTest`).
 */

/** Points en centimes (entier). */
export type Cents = number;

/** Valeur d'une réponse locale, telle que la notation la lit. */
export interface ScoredAnswer {
  valueText: string | null;
  valueOptions: string[] | null;
  done: boolean | null;
  verdict?: StudyVerdict | null;
}

/** `Math.round(Number(x) * 100)` ; null, absent ou illisible → 0. */
export function toCents(points: number | string | null | undefined): Cents {
  if (points == null) return 0;
  const n = Number(points);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/** Centimes → points (affichage seulement). */
export function centsToPoints(c: Cents): number {
  return c / 100;
}

/**
 * Arrondi half-up de `num / den` (num ≥ 0, den > 0), comme `BigDecimal.divide(…, HALF_UP)` à l'échelle des
 * centimes : `floor((2 × num + den) / (2 × den))`, en entiers.
 */
export function roundHalfUpDiv(num: number, den: number): number {
  return Math.floor((2 * num + den) / (2 * den));
}

/** Miroir de `StudyQuestion.graded(type)` : notés = tous sauf EXERCICE et CONSIGNE (RG-ETU-09). */
export function isGraded(type: StudyQuestionType): boolean {
  return type !== 'EXERCICE' && type !== 'CONSIGNE';
}

/**
 * `String.isBlank()` de Java : uniquement des blancs au sens de `Character.isWhitespace` — séparateurs Unicode Zs / Zl
 * / Zp SAUF les espaces insécables U+00A0, U+2007 et U+202F, plus \t \n U+000B \f \r et U+001C..U+001F. Revue OFF-1
 * (JP 07/12) : le `\s` de JavaScript compte AUSSI les insécables (clavier iOS français) — une réponse faite d'une
 * espace insécable est « répondue » pour le serveur, elle doit l'être ici (cas S18).
 */
const JAVA_BLANK = /^[\t\n\u000B\f\r\u001C-\u001F\u0020\u1680\u2000-\u2006\u2008-\u200A\u2028\u2029\u205F\u3000]*$/;
function isBlank(s: string): boolean {
  return JAVA_BLANK.test(s);
}

/** `String.trim()` de Java : retire les caractères ≤ U+0020 aux deux bouts (pas les espaces Unicode). */
function javaTrim(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && s.charCodeAt(start) <= 0x20) start += 1;
  while (end > start && s.charCodeAt(end - 1) <= 0x20) end -= 1;
  return s.slice(start, end);
}

/** `StudyServiceImpl.trimToNull` (exporté : le texte saisi est gardé BRUT sur le téléphone, rogné à l'envoi). */
export function trimToNull(s: string | null | undefined): string | null {
  if (s == null) return null;
  const t = javaTrim(s);
  return t.length === 0 ? null : t;
}

/** Contrat Étude §2.3 — « répondue » : texte non vide, au moins une valeur cochée, ou exercice fait. */
export function isAnsweredValue(a: Pick<ScoredAnswer, 'valueText' | 'valueOptions' | 'done'> | null | undefined): boolean {
  if (!a) return false;
  return (
    (a.valueText != null && !isBlank(a.valueText)) || (!!a.valueOptions && a.valueOptions.length > 0) || a.done === true
  );
}

/** D-ETU-38 — rang de premier niveau : le sien, ou celui de son parent pour une sous-question. */
export function topOrder(q: StudyQuestionView, byId: Map<string, StudyQuestionView>): number {
  const parent = q.parentId ? byId.get(q.parentId) : undefined;
  return parent ? parent.orderIndex : q.orderIndex;
}

/** D-ETU-38 / 40 — questions dont le rang de premier niveau est dans [first, last] (`last` null = fin de la leçon). */
export function rangeOf(questions: StudyQuestionView[], first: number, last: number | null): StudyQuestionView[] {
  const byId = new Map(questions.map((q) => [q.id, q]));
  return questions.filter((q) => {
    const top = topOrder(q, byId);
    return top >= first && (last == null || top <= last);
  });
}

/** Rang (`orderIndex`) de la question de PREMIER niveau de numéro `number` ; null si inconnue. */
export function orderOfTopNumber(questions: StudyQuestionView[], number: string | null | undefined): number | null {
  if (!number) return null;
  const q = questions.find((x) => !x.parentId && x.number === number);
  return q ? q.orderIndex : null;
}

/** RG-ETU-05 : `set(cochées) == set(clé) ? points : 0` (clé vide → 0). */
export function exactPoints(points: Cents, checked: string[] | null, key: string[] | null): Cents {
  const expected = new Set(key ?? []);
  const given = new Set(checked ?? []);
  if (expected.size === 0 || expected.size !== given.size) return 0;
  for (const k of expected) if (!given.has(k)) return 0;
  return points;
}

/**
 * RG-ETU-06 : `points × max(0, bonnes cochées − mauvaises cochées) / nombre de bonnes`, arrondi half-up aux
 * centimes. Ex. Q11 (4 pts, clé b, c, f, g) cochée b, c, f, a → 2.
 */
export function choicePoints(points: Cents, checked: string[] | null, key: string[] | null): Cents {
  const expected = new Set(key ?? []);
  if (expected.size === 0) return 0;
  const given = new Set(checked ?? []);
  let good = 0;
  given.forEach((g) => {
    if (expected.has(g)) good += 1;
  });
  const bad = given.size - good;
  const net = Math.max(0, good - bad);
  return roundHalfUpDiv(points * net, expected.size);
}

/** RG-ETU-07 : Juste 100 %, À préciser 50 % (half-up), À revoir 0. */
export function verdictPoints(points: Cents, verdict: StudyVerdict): Cents {
  switch (verdict) {
    case 'JUSTE':
      return points;
    case 'A_PRECISER':
      return roundHalfUpDiv(points, 2);
    default:
      return 0;
  }
}

/**
 * `correct(q, a)` + `autoPoints(q, a)` du serveur, sans ajustement (le téléphone n'en a jamais). `null` = non
 * corrigée (OUVERTE sans avis : compte 0, D-ETU-12). Une réponse absente (aucune ligne côté serveur) vaut 0.
 */
export function answerPoints(q: StudyQuestionView, a: ScoredAnswer | null | undefined): Cents | null {
  const p = toCents(q.points ?? 0);
  switch (q.type) {
    case 'OUVERTE':
      return a?.verdict ? verdictPoints(p, a.verdict) : null;
    case 'EXERCICE':
    case 'CONSIGNE':
      return 0;
    case 'VRAI_FAUX':
    case 'OUI_NON':
    case 'CHOIX_UNIQUE':
      return a ? exactPoints(p, a.valueOptions, q.answerKey) : 0;
    case 'CHOIX_MULTIPLE':
      return a ? choicePoints(p, a.valueOptions, q.answerKey) : 0;
    case 'PERSONNELLE':
      return isAnsweredValue(a) ? p : 0;
    default:
      return 0;
  }
}

/**
 * Note et barème d'une copie sur la plage [first, last] : `maxScore` = Σ points des questions NOTÉES de la plage
 * (RG-ETU-02b) ; `score` = Σ des points des réponses DONNÉES de la plage (RG-ETU-11, `score(within(…))`).
 * `answers` est indexé par `questionId` de l'instantané de la leçon.
 */
export function provisionalScore(
  questions: StudyQuestionView[],
  range: { first: number; last: number | null },
  answers: Record<string, ScoredAnswer | undefined>,
): { score: Cents; maxScore: Cents } {
  const inRange = rangeOf(questions, range.first, range.last);
  let maxScore = 0;
  let score = 0;
  for (const q of inRange) {
    if (isGraded(q.type)) maxScore += toCents(q.points ?? 0);
    const a = answers[q.id];
    if (a && isAnsweredValue(a)) score += answerPoints(q, a) ?? 0;
  }
  return { score, maxScore };
}

export type NormalizedAnswer = { valueText: string | null; valueOptions: string[] | null; done: boolean } | null;

const TRUE_FALSE = ['VRAI', 'FAUX'];
const YES_NO = ['OUI', 'NON'];

/**
 * Miroir exact de `normalize()` (contrat Étude §2.3) : `null` = réponse vide (efface) ; une forme refusée par le
 * serveur (mauvais champ, clé inconnue ou en double, deux valeurs pour un choix unique, réponse à une CONSIGNE) est
 * refusée ici aussi — le téléphone n'envoie jamais ce que le serveur rejetterait (STUDY_INVALID_ANSWER).
 */
export function normalizeStudyAnswer(
  q: StudyQuestionView,
  input: { valueText?: string | null; valueOptions?: string[] | null; done?: boolean | null },
): { ok: true; value: NormalizedAnswer } | { ok: false; code: 'STUDY_INVALID_ANSWER' } {
  const invalid = { ok: false as const, code: 'STUDY_INVALID_ANSWER' as const };
  const text = trimToNull(input.valueText);
  const options = (input.valueOptions ?? []).map((o) => trimToNull(o)).filter((o): o is string => o != null);
  const done = input.done === true;
  const type = q.type;
  const yesNoPersonal = type === 'PERSONNELLE' && q.answerFormat === 'YES_NO';
  const wantsText = type === 'OUVERTE' || (type === 'PERSONNELLE' && !yesNoPersonal);
  const wantsOptions =
    type === 'VRAI_FAUX' || type === 'OUI_NON' || type === 'CHOIX_UNIQUE' || type === 'CHOIX_MULTIPLE' || yesNoPersonal;
  const wantsDone = type === 'EXERCICE';
  if ((text != null && !wantsText) || (options.length > 0 && !wantsOptions) || (done && !wantsDone)) return invalid;
  if (wantsText) return { ok: true, value: text == null ? null : { valueText: text, valueOptions: null, done: false } };
  if (wantsDone) return { ok: true, value: done ? { valueText: null, valueOptions: null, done: true } : null };
  if (options.length === 0) return { ok: true, value: null };
  if (type === 'CHOIX_UNIQUE' || type === 'CHOIX_MULTIPLE') {
    const keys = new Set((q.options ?? []).map((o) => o.key).filter((k) => k != null));
    if (new Set(options).size !== options.length) return invalid;
    if (!options.every((o) => keys.has(o))) return invalid;
    if (type === 'CHOIX_UNIQUE' && options.length !== 1) return invalid;
    return { ok: true, value: { valueText: null, valueOptions: options, done: false } };
  }
  const allowed = type === 'VRAI_FAUX' ? TRUE_FALSE : YES_NO;
  const value = options[0].toUpperCase();
  if (options.length !== 1 || !allowed.includes(value)) return invalid;
  return { ok: true, value: { valueText: null, valueOptions: [value], done: false } };
}

// ─── Cas de référence (contrat §9.4) ─────────────────────────────────────────────────────────

function refQuestion(
  id: string,
  number: string,
  type: StudyQuestionType,
  points: number,
  orderIndex: number,
  extra?: Partial<StudyQuestionView>,
): StudyQuestionView {
  return {
    id,
    number,
    parentId: null,
    statement: id,
    type,
    answerFormat: null,
    options: null,
    points,
    bibleReference: null,
    orderIndex,
    answerKey: null,
    expectedAnswer: null,
    ...extra,
  };
}

/**
 * `__DEV__` seulement (appelé une fois par `OfflineSync`) : rejoue les cas S1..S18 du §9.4 — les MÊMES que
 * `StudyOfflineScoringParityTest` côté serveur. Renvoie la liste des écarts (vide = portage conforme).
 */
export function selfCheckStudyScoring(): string[] {
  const errors: string[] = [];
  const eq = (label: string, got: unknown, want: unknown) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      errors.push(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    }
  };
  const B = ['b', 'c', 'f', 'g'];
  eq('S1', choicePoints(400, ['b', 'c', 'f', 'a'], B), 200);
  eq('S2', choicePoints(400, ['b', 'c', 'f', 'g'], B), 400);
  eq('S3', choicePoints(400, ['a', 'd', 'e', 'b'], B), 0);
  eq('S4', choicePoints(300, ['b'], B), 75);
  eq('S5', choicePoints(100, ['a'], ['a', 'b', 'c']), 33);
  eq('S6', choicePoints(250, ['a'], ['a', 'b', 'c']), 83);
  eq('S7', choicePoints(50, ['a'], ['a', 'b', 'c', 'd']), 13);
  eq('S8a', exactPoints(100, ['VRAI'], ['VRAI']), 100);
  eq('S8b', exactPoints(100, ['FAUX'], ['VRAI']), 0);
  eq('S8c', exactPoints(200, ['d'], ['d']), 200);
  eq('S8d', exactPoints(100, ['d'], null), 0);
  eq('S9a', verdictPoints(200, 'JUSTE'), 200);
  eq('S9b', verdictPoints(300, 'A_PRECISER'), 150);
  eq('S9c', verdictPoints(200, 'A_REVOIR'), 0);
  eq('S10a', verdictPoints(25, 'A_PRECISER'), 13);
  eq('S10b', verdictPoints(125, 'A_PRECISER'), 63);

  const options = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((k) => ({ key: k, label: k }));
  const q1 = refQuestion('q1', '1', 'OUVERTE', 2, 1);
  const q5 = refQuestion('q5', '5', 'OUI_NON', 1, 5, { answerKey: ['OUI'] });
  const q6 = refQuestion('q6', '6', 'VRAI_FAUX', 1, 6, { answerKey: ['VRAI'] });
  const q7 = refQuestion('q7', '7', 'CONSIGNE', 0, 7);
  const q7a = refQuestion('q7a', '7.a', 'OUVERTE', 1, 8, { parentId: 'q7' });
  const q11 = refQuestion('q11', '11', 'CHOIX_MULTIPLE', 4, 11, { options, answerKey: B });
  const q12 = refQuestion('q12', '12', 'EXERCICE', 0, 12);
  const q13 = refQuestion('q13', '13', 'PERSONNELLE', 1, 13, { answerFormat: 'YES_NO' });
  const lesson = [q1, q5, q6, q7, q7a, q11, q12, q13];

  const given: Record<string, ScoredAnswer> = {};
  const put = (q: StudyQuestionView, input: { valueText?: string; valueOptions?: string[]; done?: boolean }, verdict?: StudyVerdict) => {
    const n = normalizeStudyAnswer(q, input);
    if (!n.ok || !n.value) {
      errors.push(`fixture ${q.id}: not normalized`);
      return;
    }
    given[q.id] = { ...n.value, verdict: verdict ?? null };
  };
  put(q1, { valueText: 'texte' }, 'A_PRECISER');
  put(q5, { valueOptions: ['NON'] });
  put(q6, { valueOptions: ['vrai'] });
  put(q7a, { valueText: 'x' });
  put(q11, { valueOptions: ['b', 'c', 'f', 'a'] });
  put(q12, { done: true });
  put(q13, { valueOptions: ['NON'] });
  eq('S11', provisionalScore(lesson, { first: 1, last: null }, given), { score: 500, maxScore: 1000 });
  eq('S12', provisionalScore(lesson, { first: 5, last: 11 }, given), { score: 300, maxScore: 700 });

  eq('S13', normalizeStudyAnswer(q11, { valueOptions: ['b', 'b'] }).ok, false);
  eq('S14', normalizeStudyAnswer(q11, { valueOptions: ['z'] }).ok, false);
  const s15 = normalizeStudyAnswer(q5, { valueOptions: ['oui'] });
  eq('S15', s15.ok ? s15.value?.valueOptions : null, ['OUI']);
  eq('S16', normalizeStudyAnswer(q7, { valueText: 'texte' }).ok, false);
  const s17 = normalizeStudyAnswer(q1, { valueText: '  ' });
  eq('S17', s17.ok ? s17.value : 'error', null);
  // S18 (revue OFF-1, JP 07/12) : une PERSONNELLE texte réduite à une espace insécable est RÉPONDUE (Java isBlank).
  const q14 = refQuestion('q14', '14', 'PERSONNELLE', 1, 14);
  const s18 = normalizeStudyAnswer(q14, { valueText: '\u00A0' });
  eq('S18', s18.ok && s18.value ? [isAnsweredValue(s18.value), answerPoints(q14, s18.value)] : 'error', [true, 100]);
  return errors;
}
