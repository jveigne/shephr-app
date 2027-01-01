import i18n from 'i18next';

/**
 * Noms de pays et de continents dans la langue affichée (JP 30/12, contrat « Retour de Rhoda » §9.2,
 * RG-RHO-33 à 35). Le nom ENREGISTRÉ reste le nom français (`name`) : ce fichier ne sert qu'à
 * l'affichage, au tri et à la recherche.
 *
 * Table recopiée de `shephr-webapp/src/lib/countries.ts` (ISO 3166-1 alpha-2) — garder les deux d'accord.
 */
export interface CountryRef {
  code: string;
  fr: string;
  en: string;
}

export const COUNTRIES: CountryRef[] = [
  { code: 'DZ', fr: 'Algérie', en: 'Algeria' },
  { code: 'AO', fr: 'Angola', en: 'Angola' },
  { code: 'BJ', fr: 'Bénin', en: 'Benin' },
  { code: 'BW', fr: 'Botswana', en: 'Botswana' },
  { code: 'BF', fr: 'Burkina Faso', en: 'Burkina Faso' },
  { code: 'BI', fr: 'Burundi', en: 'Burundi' },
  { code: 'CM', fr: 'Cameroun', en: 'Cameroon' },
  { code: 'CV', fr: 'Cap-Vert', en: 'Cape Verde' },
  { code: 'CF', fr: 'République centrafricaine', en: 'Central African Republic' },
  { code: 'TD', fr: 'Tchad', en: 'Chad' },
  { code: 'KM', fr: 'Comores', en: 'Comoros' },
  { code: 'CG', fr: 'Congo', en: 'Congo' },
  { code: 'CD', fr: 'République démocratique du Congo', en: 'DR Congo' },
  { code: 'CI', fr: 'Côte d\'Ivoire', en: 'Ivory Coast' },
  { code: 'DJ', fr: 'Djibouti', en: 'Djibouti' },
  { code: 'EG', fr: 'Égypte', en: 'Egypt' },
  { code: 'GQ', fr: 'Guinée équatoriale', en: 'Equatorial Guinea' },
  { code: 'ER', fr: 'Érythrée', en: 'Eritrea' },
  { code: 'SZ', fr: 'Eswatini', en: 'Eswatini' },
  { code: 'ET', fr: 'Éthiopie', en: 'Ethiopia' },
  { code: 'GA', fr: 'Gabon', en: 'Gabon' },
  { code: 'GM', fr: 'Gambie', en: 'Gambia' },
  { code: 'GH', fr: 'Ghana', en: 'Ghana' },
  { code: 'GN', fr: 'Guinée', en: 'Guinea' },
  { code: 'GW', fr: 'Guinée-Bissau', en: 'Guinea-Bissau' },
  { code: 'KE', fr: 'Kenya', en: 'Kenya' },
  { code: 'LS', fr: 'Lesotho', en: 'Lesotho' },
  { code: 'LR', fr: 'Libéria', en: 'Liberia' },
  { code: 'LY', fr: 'Libye', en: 'Libya' },
  { code: 'MG', fr: 'Madagascar', en: 'Madagascar' },
  { code: 'MW', fr: 'Malawi', en: 'Malawi' },
  { code: 'ML', fr: 'Mali', en: 'Mali' },
  { code: 'MR', fr: 'Mauritanie', en: 'Mauritania' },
  { code: 'MU', fr: 'Maurice', en: 'Mauritius' },
  { code: 'MA', fr: 'Maroc', en: 'Morocco' },
  { code: 'MZ', fr: 'Mozambique', en: 'Mozambique' },
  { code: 'NA', fr: 'Namibie', en: 'Namibia' },
  { code: 'NE', fr: 'Niger', en: 'Niger' },
  { code: 'NG', fr: 'Nigéria', en: 'Nigeria' },
  { code: 'RW', fr: 'Rwanda', en: 'Rwanda' },
  { code: 'ST', fr: 'Sao Tomé-et-Principe', en: 'Sao Tome and Principe' },
  { code: 'SN', fr: 'Sénégal', en: 'Senegal' },
  { code: 'SC', fr: 'Seychelles', en: 'Seychelles' },
  { code: 'SL', fr: 'Sierra Leone', en: 'Sierra Leone' },
  { code: 'SO', fr: 'Somalie', en: 'Somalia' },
  { code: 'ZA', fr: 'Afrique du Sud', en: 'South Africa' },
  { code: 'SS', fr: 'Soudan du Sud', en: 'South Sudan' },
  { code: 'SD', fr: 'Soudan', en: 'Sudan' },
  { code: 'TZ', fr: 'Tanzanie', en: 'Tanzania' },
  { code: 'TG', fr: 'Togo', en: 'Togo' },
  { code: 'TN', fr: 'Tunisie', en: 'Tunisia' },
  { code: 'UG', fr: 'Ouganda', en: 'Uganda' },
  { code: 'ZM', fr: 'Zambie', en: 'Zambia' },
  { code: 'ZW', fr: 'Zimbabwe', en: 'Zimbabwe' },
  { code: 'AL', fr: 'Albanie', en: 'Albania' },
  { code: 'AD', fr: 'Andorre', en: 'Andorra' },
  { code: 'AT', fr: 'Autriche', en: 'Austria' },
  { code: 'BY', fr: 'Biélorussie', en: 'Belarus' },
  { code: 'BE', fr: 'Belgique', en: 'Belgium' },
  { code: 'BA', fr: 'Bosnie-Herzégovine', en: 'Bosnia and Herzegovina' },
  { code: 'BG', fr: 'Bulgarie', en: 'Bulgaria' },
  { code: 'HR', fr: 'Croatie', en: 'Croatia' },
  { code: 'CY', fr: 'Chypre', en: 'Cyprus' },
  { code: 'CZ', fr: 'Tchéquie', en: 'Czechia' },
  { code: 'DK', fr: 'Danemark', en: 'Denmark' },
  { code: 'EE', fr: 'Estonie', en: 'Estonia' },
  { code: 'FI', fr: 'Finlande', en: 'Finland' },
  { code: 'FR', fr: 'France', en: 'France' },
  { code: 'DE', fr: 'Allemagne', en: 'Germany' },
  { code: 'GR', fr: 'Grèce', en: 'Greece' },
  { code: 'HU', fr: 'Hongrie', en: 'Hungary' },
  { code: 'IS', fr: 'Islande', en: 'Iceland' },
  { code: 'IE', fr: 'Irlande', en: 'Ireland' },
  { code: 'IT', fr: 'Italie', en: 'Italy' },
  { code: 'XK', fr: 'Kosovo', en: 'Kosovo' },
  { code: 'LV', fr: 'Lettonie', en: 'Latvia' },
  { code: 'LI', fr: 'Liechtenstein', en: 'Liechtenstein' },
  { code: 'LT', fr: 'Lituanie', en: 'Lithuania' },
  { code: 'LU', fr: 'Luxembourg', en: 'Luxembourg' },
  { code: 'MT', fr: 'Malte', en: 'Malta' },
  { code: 'MD', fr: 'Moldavie', en: 'Moldova' },
  { code: 'MC', fr: 'Monaco', en: 'Monaco' },
  { code: 'ME', fr: 'Monténégro', en: 'Montenegro' },
  { code: 'NL', fr: 'Pays-Bas', en: 'Netherlands' },
  { code: 'MK', fr: 'Macédoine du Nord', en: 'North Macedonia' },
  { code: 'NO', fr: 'Norvège', en: 'Norway' },
  { code: 'PL', fr: 'Pologne', en: 'Poland' },
  { code: 'PT', fr: 'Portugal', en: 'Portugal' },
  { code: 'RO', fr: 'Roumanie', en: 'Romania' },
  { code: 'RU', fr: 'Russie', en: 'Russia' },
  { code: 'SM', fr: 'Saint-Marin', en: 'San Marino' },
  { code: 'RS', fr: 'Serbie', en: 'Serbia' },
  { code: 'SK', fr: 'Slovaquie', en: 'Slovakia' },
  { code: 'SI', fr: 'Slovénie', en: 'Slovenia' },
  { code: 'ES', fr: 'Espagne', en: 'Spain' },
  { code: 'SE', fr: 'Suède', en: 'Sweden' },
  { code: 'CH', fr: 'Suisse', en: 'Switzerland' },
  { code: 'UA', fr: 'Ukraine', en: 'Ukraine' },
  { code: 'GB', fr: 'Royaume-Uni', en: 'United Kingdom' },
  { code: 'VA', fr: 'Vatican', en: 'Vatican City' },
  { code: 'AF', fr: 'Afghanistan', en: 'Afghanistan' },
  { code: 'AM', fr: 'Arménie', en: 'Armenia' },
  { code: 'AZ', fr: 'Azerbaïdjan', en: 'Azerbaijan' },
  { code: 'BH', fr: 'Bahreïn', en: 'Bahrain' },
  { code: 'BD', fr: 'Bangladesh', en: 'Bangladesh' },
  { code: 'BT', fr: 'Bhoutan', en: 'Bhutan' },
  { code: 'BN', fr: 'Brunéi', en: 'Brunei' },
  { code: 'KH', fr: 'Cambodge', en: 'Cambodia' },
  { code: 'CN', fr: 'Chine', en: 'China' },
  { code: 'GE', fr: 'Géorgie', en: 'Georgia' },
  { code: 'IN', fr: 'Inde', en: 'India' },
  { code: 'ID', fr: 'Indonésie', en: 'Indonesia' },
  { code: 'IR', fr: 'Iran', en: 'Iran' },
  { code: 'IQ', fr: 'Irak', en: 'Iraq' },
  { code: 'IL', fr: 'Israël', en: 'Israel' },
  { code: 'JP', fr: 'Japon', en: 'Japan' },
  { code: 'JO', fr: 'Jordanie', en: 'Jordan' },
  { code: 'KZ', fr: 'Kazakhstan', en: 'Kazakhstan' },
  { code: 'KW', fr: 'Koweït', en: 'Kuwait' },
  { code: 'KG', fr: 'Kirghizistan', en: 'Kyrgyzstan' },
  { code: 'LA', fr: 'Laos', en: 'Laos' },
  { code: 'LB', fr: 'Liban', en: 'Lebanon' },
  { code: 'MY', fr: 'Malaisie', en: 'Malaysia' },
  { code: 'MV', fr: 'Maldives', en: 'Maldives' },
  { code: 'MN', fr: 'Mongolie', en: 'Mongolia' },
  { code: 'MM', fr: 'Birmanie', en: 'Myanmar' },
  { code: 'NP', fr: 'Népal', en: 'Nepal' },
  { code: 'KP', fr: 'Corée du Nord', en: 'North Korea' },
  { code: 'OM', fr: 'Oman', en: 'Oman' },
  { code: 'PK', fr: 'Pakistan', en: 'Pakistan' },
  { code: 'PS', fr: 'Palestine', en: 'Palestine' },
  { code: 'PH', fr: 'Philippines', en: 'Philippines' },
  { code: 'QA', fr: 'Qatar', en: 'Qatar' },
  { code: 'SA', fr: 'Arabie saoudite', en: 'Saudi Arabia' },
  { code: 'SG', fr: 'Singapour', en: 'Singapore' },
  { code: 'KR', fr: 'Corée du Sud', en: 'South Korea' },
  { code: 'LK', fr: 'Sri Lanka', en: 'Sri Lanka' },
  { code: 'SY', fr: 'Syrie', en: 'Syria' },
  { code: 'TW', fr: 'Taïwan', en: 'Taiwan' },
  { code: 'TJ', fr: 'Tadjikistan', en: 'Tajikistan' },
  { code: 'TH', fr: 'Thaïlande', en: 'Thailand' },
  { code: 'TL', fr: 'Timor oriental', en: 'Timor-Leste' },
  { code: 'TR', fr: 'Turquie', en: 'Turkey' },
  { code: 'TM', fr: 'Turkménistan', en: 'Turkmenistan' },
  { code: 'AE', fr: 'Émirats arabes unis', en: 'United Arab Emirates' },
  { code: 'UZ', fr: 'Ouzbékistan', en: 'Uzbekistan' },
  { code: 'VN', fr: 'Viêt Nam', en: 'Vietnam' },
  { code: 'YE', fr: 'Yémen', en: 'Yemen' },
  { code: 'AG', fr: 'Antigua-et-Barbuda', en: 'Antigua and Barbuda' },
  { code: 'BS', fr: 'Bahamas', en: 'Bahamas' },
  { code: 'BB', fr: 'Barbade', en: 'Barbados' },
  { code: 'BZ', fr: 'Belize', en: 'Belize' },
  { code: 'CA', fr: 'Canada', en: 'Canada' },
  { code: 'CR', fr: 'Costa Rica', en: 'Costa Rica' },
  { code: 'CU', fr: 'Cuba', en: 'Cuba' },
  { code: 'DM', fr: 'Dominique', en: 'Dominica' },
  { code: 'DO', fr: 'République dominicaine', en: 'Dominican Republic' },
  { code: 'SV', fr: 'Salvador', en: 'El Salvador' },
  { code: 'GD', fr: 'Grenade', en: 'Grenada' },
  { code: 'GT', fr: 'Guatemala', en: 'Guatemala' },
  { code: 'HT', fr: 'Haïti', en: 'Haiti' },
  { code: 'HN', fr: 'Honduras', en: 'Honduras' },
  { code: 'JM', fr: 'Jamaïque', en: 'Jamaica' },
  { code: 'MX', fr: 'Mexique', en: 'Mexico' },
  { code: 'NI', fr: 'Nicaragua', en: 'Nicaragua' },
  { code: 'PA', fr: 'Panama', en: 'Panama' },
  { code: 'KN', fr: 'Saint-Kitts-et-Nevis', en: 'Saint Kitts and Nevis' },
  { code: 'LC', fr: 'Sainte-Lucie', en: 'Saint Lucia' },
  { code: 'VC', fr: 'Saint-Vincent-et-les-Grenadines', en: 'Saint Vincent and the Grenadines' },
  { code: 'TT', fr: 'Trinité-et-Tobago', en: 'Trinidad and Tobago' },
  { code: 'US', fr: 'États-Unis', en: 'United States' },
  { code: 'AR', fr: 'Argentine', en: 'Argentina' },
  { code: 'BO', fr: 'Bolivie', en: 'Bolivia' },
  { code: 'BR', fr: 'Brésil', en: 'Brazil' },
  { code: 'CL', fr: 'Chili', en: 'Chile' },
  { code: 'CO', fr: 'Colombie', en: 'Colombia' },
  { code: 'EC', fr: 'Équateur', en: 'Ecuador' },
  { code: 'GY', fr: 'Guyana', en: 'Guyana' },
  { code: 'PY', fr: 'Paraguay', en: 'Paraguay' },
  { code: 'PE', fr: 'Pérou', en: 'Peru' },
  { code: 'SR', fr: 'Suriname', en: 'Suriname' },
  { code: 'UY', fr: 'Uruguay', en: 'Uruguay' },
  { code: 'VE', fr: 'Venezuela', en: 'Venezuela' },
  { code: 'AU', fr: 'Australie', en: 'Australia' },
  { code: 'FJ', fr: 'Fidji', en: 'Fiji' },
  { code: 'KI', fr: 'Kiribati', en: 'Kiribati' },
  { code: 'MH', fr: 'Îles Marshall', en: 'Marshall Islands' },
  { code: 'FM', fr: 'Micronésie', en: 'Micronesia' },
  { code: 'NR', fr: 'Nauru', en: 'Nauru' },
  { code: 'NZ', fr: 'Nouvelle-Zélande', en: 'New Zealand' },
  { code: 'PW', fr: 'Palaos', en: 'Palau' },
  { code: 'PG', fr: 'Papouasie-Nouvelle-Guinée', en: 'Papua New Guinea' },
  { code: 'WS', fr: 'Samoa', en: 'Samoa' },
  { code: 'SB', fr: 'Îles Salomon', en: 'Solomon Islands' },
  { code: 'TO', fr: 'Tonga', en: 'Tonga' },
  { code: 'TV', fr: 'Tuvalu', en: 'Tuvalu' },
  { code: 'VU', fr: 'Vanuatu', en: 'Vanuatu' },
];

const CONTINENTS: CountryRef[] = [
  { code: 'EUROPE', fr: 'Europe', en: 'Europe' },
  { code: 'AFRIQUE', fr: 'Afrique', en: 'Africa' },
  { code: 'ASIE', fr: 'Asie', en: 'Asia' },
  { code: 'AMERIQUE_NORD', fr: 'Amérique du Nord', en: 'North America' },
  { code: 'AMERIQUE_SUD', fr: 'Amérique du Sud', en: 'South America' },
  { code: 'OCEANIE', fr: 'Océanie', en: 'Oceania' },
];

/** Lieu servi par l'API : plusieurs réponses ne portent que le nom français, sans code. */
export interface NamedPlace {
  name?: string | null;
  nameEn?: string | null;
  code?: string | null;
}

const isEnglish = (lang: string) => (lang ?? '').toLowerCase().startsWith('en');
const uiLang = () => i18n.language ?? 'fr';

function displayName(place: NamedPlace, refs: CountryRef[], lang: string): string {
  const name = place.name?.trim() ?? '';
  if (!isEnglish(lang)) return name;
  const byName = refs.find((r) => r.fr === name)?.en;
  const nameEn = place.nameEn?.trim();
  // `nameEn` égal au nom français : c'est l'ancien repli de la création (« Royaume-Uni » recopié), pas
  // une traduction. On ne le remplace que si le nom français est celui de la table.
  if (nameEn) return nameEn === name ? byName ?? nameEn : nameEn;
  const code = place.code?.trim().toUpperCase();
  return (code ? refs.find((r) => r.code === code)?.en : undefined) ?? byName ?? name;
}

/** RG-RHO-33 — français : `name` ; anglais : `nameEn`, sinon la table (code, puis nom exact), sinon `name`. */
export const countryDisplayName = (c: NamedPlace, lang: string = uiLang()): string => displayName(c, COUNTRIES, lang);

/** RG-RHO-35 — même règle pour un continent. */
export const continentDisplayName = (c: NamedPlace, lang: string = uiLang()): string => displayName(c, CONTINENTS, lang);

/** Nom d'un nœud d'organisation : seuls la nation et le continent se traduisent. */
export function placeDisplayName(level: string, name: string, lang: string = uiLang()): string {
  if (level === 'COUNTRY' || level === 'countries') return countryDisplayName({ name }, lang);
  if (level === 'continents') return continentDisplayName({ name }, lang);
  return name;
}

/** RG-RHO-34 — tri dans la langue affichée (copie, la liste reçue n'est pas modifiée). */
export function sortCountries<T extends NamedPlace>(list: T[], lang: string = uiLang()): T[] {
  const locale = isEnglish(lang) ? 'en' : 'fr';
  return [...list].sort((a, b) => countryDisplayName(a, lang).localeCompare(countryDisplayName(b, lang), locale));
}

/** RG-RHO-34 — texte de recherche : les deux langues, et le code s'il est connu. */
export function countrySearchText(c: NamedPlace): string {
  return [c.name, countryDisplayName(c, 'en'), c.code].filter(Boolean).join(' ');
}

/** Options de `Picker`, triées et trouvables dans les deux langues. */
export function countryOptions(
  list: (NamedPlace & { id: string })[],
  lang: string = uiLang(),
): { id: string; label: string; keywords: string }[] {
  return sortCountries(list, lang).map((c) => ({
    id: c.id,
    label: countryDisplayName(c, lang),
    keywords: countrySearchText(c),
  }));
}
