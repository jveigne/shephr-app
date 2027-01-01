const SYMBOLS: Record<string, string> = {
  GBP: '£',
  EUR: '€',
  USD: '$',
};

export const currencySymbol = (currency: string): string =>
  SYMBOLS[currency] ?? currency;

export const fmtAmount = (n: number, currency = 'GBP'): string => {
  const v = Math.abs(n);
  const grouped = v
    .toFixed(2)
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (n < 0 ? '−' : '') + currencySymbol(currency) + grouped;
};

const MONTH_SHORT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const MONTH_LONG = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

export const fmtDate = (d: Date): string =>
  `${d.getDate()} ${MONTH_SHORT[d.getMonth()]} ${d.getFullYear()}`;

const MONTH_LONG_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** `language` facultatif (JP 30/12) : sans lui, le mois reste en français, comme avant. */
export const fmtDateLong = (d: Date, language = 'fr'): string =>
  `${d.getDate()} ${(language.startsWith('en') ? MONTH_LONG_EN : MONTH_LONG)[d.getMonth()]} ${d.getFullYear()}`;

export const monthLabel = (monthIndex: number, long = false): string =>
  long ? MONTH_LONG[monthIndex] : MONTH_SHORT[monthIndex];

export const toLocalDate = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

export const parseLocalDate = (s: string): Date => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};

/**
 * Étude de l'assemblée (contrat 21/10, §1.1) — points et notes à 2 décimales au plus, affichés
 * SANS zéro inutile (`2`, `1,5`, `0,75`) ; virgule décimale en français. `null` → « – ».
 */
export const fmtPoints = (n: number | null | undefined, language = 'fr'): string => {
  if (n == null || Number.isNaN(n)) return '–';
  const s = String(Math.round(n * 100) / 100);
  return language.startsWith('fr') ? s.replace('.', ',') : s;
};
