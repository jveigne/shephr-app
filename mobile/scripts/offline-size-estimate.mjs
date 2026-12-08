#!/usr/bin/env node
/**
 * D-HL-42 (JP 08/12, chantier « hors-ligne total », lot OFF-6, contrat 07_12_2026/06 §8) — ESTIMATION de l'espace
 * occupé par le hors-ligne de Shephr pour un compte type, SANS réseau ni dépendance.
 *
 * Usage : node scripts/offline-size-estimate.mjs [--lessons=5] [--questions-per-lesson=70] [--languages=1]
 *           [--chapters=28] [--pdfs=0] [--pdf-mb=2] [--free-mb=2048]
 *
 * Affiche l'essentiel (jamais évincé), le confort par famille (PDF gardés, chapitres, détails LRU), puis le budget de
 * confort C et le niveau calculés par la formule de D-HL-34 (même code que `services/offline/storageBudget.ts`,
 * recopié : ce script ne peut pas importer de TypeScript). La mesure réelle sur l'appareil est donnée par la carte
 * « Stockage » de l'écran « Synchronisation ».
 */

// ─── Valeurs mesurées le 08/12 sur la base locale de recette (D-HL-42, JP 08/12 — contrat §8.1) ──────────────────
// Paquet Bertoua : 347 questions sur 5 leçons (une langue, FR) = 151 957 o de JSON de questions (requête du §8.1),
// soit ≈ 438 o par question ; ≈ 450 o avec les séparateurs et l'enveloppe de la leçon.
const BYTES_PER_QUESTION = 450;
/** Leçon sans ses questions (titre, portion, numéros, actions du membre). */
const BYTES_PER_LESSON = 400;
/** Notes du dirigeant au module, parties, en-têtes (≈ 4 Ko mesurés). */
const BYTES_PER_MODULE_LANGUAGE = 4 * 1024;
/** Chapitres d'enseignement (`PERSONAL`) : 28 chapitres ≈ 340 Ko, soit ≈ 12 Ko par chapitre (le plus gros ≈ 32 Ko). */
const BYTES_PER_TEACHING_CHAPTER = 12 * 1024;
/** Enveloppe `ownedStore` (schema, ownerId, savedAt, etag) par ressource. */
const ENVELOPE = 150;

// Essentiel hors paquet (estimations hautes, contrat §8.2).
const ESSENTIAL_OTHER = {
  'study.state (état des assemblées)': 20 * 1024,
  'listes Évènements (types, périmètres, mois)': 60 * 1024,
  "listes Vie d'assemblée (assemblées, modules, réunions)": 80 * 1024,
  'listes Objectifs (actif, mes engagements)': 40 * 1024,
  'listes Suivi pastoral (assemblées, statuts, aperçu)': 40 * 1024,
  'listes Enseignement (cours, parcours)': 30 * 1024,
  'listes Documents (liste, dossiers, déjà lus)': 30 * 1024,
  'pilotage lead.* (≤ 17 listes)': 150 * 1024,
  'file, magasins *.local, meta, profil': 50 * 1024,
};

// Détails LRU (confort, niveau 3) : plafonds des index × taille typique d'une entrée.
const DETAILS = [
  ['events.details (60 évènements)', 60, 3 * 1024],
  ['events.lists (12 listes)', 12, 20 * 1024],
  ['assembly.meetings-idx (60 CR)', 60, 4 * 1024],
  ['care.records-idx (80 fiches)', 80, 3 * 1024],
  ['lead.stats-idx (24 statistiques)', 24, 8 * 1024],
  ['lead.details-idx (40 détails)', 40, 6 * 1024],
];

// ─── D-HL-34 — recopie exacte de storageBudget.ts ──────────────────────────────────────────────────────────────────
const MB = 1024 * 1024;
const COMFORT_CAP_PDF = 150 * MB;
const COMFORT_CAP_TEACHING = 20 * MB;
const COMFORT_CAP_DETAILS = 10 * MB;
const COMFORT_CAP = COMFORT_CAP_PDF + COMFORT_CAP_TEACHING + COMFORT_CAP_DETAILS;
const COMFORT_SHARE = 0.1;
const FREE_NO_PRELOAD = 500 * MB;
const FREE_ESSENTIAL_ONLY = 150 * MB;

function storageLevel(free) {
  if (free == null) return 'unknown';
  if (free < FREE_ESSENTIAL_ONLY) return 'minimal';
  if (free < FREE_NO_PRELOAD) return 'reduced';
  return 'normal';
}

function comfortBudget(free, used) {
  const level = storageLevel(free);
  if (level === 'minimal') return 0;
  if (free == null) return COMFORT_CAP;
  return Math.min(COMFORT_CAP, Math.floor(COMFORT_SHARE * (free + used)));
}

// ─── Arguments ─────────────────────────────────────────────────────────────────────────────────────────────────────
function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const v = Number(hit.slice(name.length + 3));
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

const lessons = arg('lessons', 5);
const questionsPerLesson = arg('questions-per-lesson', 70);
const languages = arg('languages', 1);
const chapters = Math.min(arg('chapters', 28), 300);
const pdfs = Math.min(arg('pdfs', 0), 50);
const pdfMb = arg('pdf-mb', 2);
const freeMb = arg('free-mb', 2048);

// ─── Calcul ────────────────────────────────────────────────────────────────────────────────────────────────────────
const fmt = (b) => (b < MB ? `${Math.round(b / 1024)} Ko` : `${(b / MB).toFixed(1)} Mo`);
const line = (label, b) => console.log(`  ${label.padEnd(58, '.')} ${fmt(b).padStart(10)}`);

const bertoua =
  languages * (lessons * (questionsPerLesson * BYTES_PER_QUESTION + BYTES_PER_LESSON) + BYTES_PER_MODULE_LANGUAGE) +
  ENVELOPE;
const essentialOther = Object.values(ESSENTIAL_OTHER).reduce((s, b) => s + b, 0);
const essential = bertoua + essentialOther;

const pdfBytes = Math.min(pdfs * pdfMb * MB, COMFORT_CAP_PDF);
const teachingBytes = Math.min(chapters * (BYTES_PER_TEACHING_CHAPTER + ENVELOPE), COMFORT_CAP_TEACHING);
const detailsBytes = Math.min(
  DETAILS.reduce((s, [, n, size]) => s + n * (size + ENVELOPE), 0),
  COMFORT_CAP_DETAILS,
);
const comfort = pdfBytes + teachingBytes + detailsBytes;

const free = freeMb * MB;
const level = storageLevel(free);
const budget = comfortBudget(free, comfort);

console.log('Shephr — estimation du hors-ligne (D-HL-42)');
console.log(
  `Paramètres : ${lessons} leçons × ${questionsPerLesson} questions × ${languages} langue(s), ${chapters} chapitres, ` +
    `${pdfs} PDF × ${pdfMb} Mo, ${freeMb} Mo libres\n`,
);
console.log('ESSENTIEL (jamais évincé)');
line('Paquet Bertoua study.content', bertoua);
Object.entries(ESSENTIAL_OTHER).forEach(([label, b]) => line(label, b));
line('Total essentiel', essential);
console.log('\nCONFORT (évincé selon l’espace libre, dans cet ordre)');
line(`1. PDF gardés (${pdfs})`, pdfBytes);
line(`2. Chapitres d'enseignement (${chapters})`, teachingBytes);
DETAILS.forEach(([label, n, size]) => line(`3. ${label}`, Math.min(n * (size + ENVELOPE), COMFORT_CAP_DETAILS)));
line('Total confort (U)', comfort);
console.log('\nBUDGET (D-HL-34)');
console.log(`  Niveau : ${level}`);
line('Budget confort C = min(180 Mo, 10 % × (L + U))', budget);
console.log(`  Préchargement des cours : ${level === 'normal' && comfort < budget ? 'oui' : 'non'}`);
if (comfort > budget) {
  let need = comfort - budget;
  const order = [
    ['PDF gardés', pdfBytes],
    ['chapitres', teachingBytes],
    ['détails LRU', detailsBytes],
  ];
  console.log(`  Éviction nécessaire : ${fmt(need)}`);
  for (const [label, b] of order) {
    if (need <= 0) break;
    const take = Math.min(b, need);
    if (take > 0) line(`    → ${label}`, take);
    need -= take;
  }
} else {
  console.log('  Aucune éviction.');
}
line('Total sur le téléphone après calcul', essential + Math.min(comfort, budget));
