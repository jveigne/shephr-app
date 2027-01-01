/**
 * JP 30/12 (contrat 30_12_2026/02 §9.2, RG-RHO-33 à 35) — NOMS DE PAYS dans la langue affichée. Le serveur porte un nom
 * français (`name`) et, sur certaines réponses seulement, `nameEn` et `code` : l'anglais est alors déduit de la table
 * ci-dessous (reprise de `shephr-webapp/src/lib/countries.ts`). Affichage seul : la valeur enregistrée ne change jamais.
 */

export interface CountryLike {
  name: string;
  nameEn?: string | null;
  code?: string | null;
}

/** [code ISO alpha-2, nom français, nom anglais] */
const COUNTRIES: readonly (readonly [string, string, string])[] = [
  ['AD', 'Andorre', 'Andorra'],
  ['AE', 'Émirats arabes unis', 'United Arab Emirates'],
  ['AF', 'Afghanistan', 'Afghanistan'],
  ['AG', 'Antigua-et-Barbuda', 'Antigua and Barbuda'],
  ['AL', 'Albanie', 'Albania'],
  ['AM', 'Arménie', 'Armenia'],
  ['AO', 'Angola', 'Angola'],
  ['AR', 'Argentine', 'Argentina'],
  ['AT', 'Autriche', 'Austria'],
  ['AU', 'Australie', 'Australia'],
  ['AZ', 'Azerbaïdjan', 'Azerbaijan'],
  ['BA', 'Bosnie-Herzégovine', 'Bosnia and Herzegovina'],
  ['BB', 'Barbade', 'Barbados'],
  ['BD', 'Bangladesh', 'Bangladesh'],
  ['BE', 'Belgique', 'Belgium'],
  ['BF', 'Burkina Faso', 'Burkina Faso'],
  ['BG', 'Bulgarie', 'Bulgaria'],
  ['BH', 'Bahreïn', 'Bahrain'],
  ['BI', 'Burundi', 'Burundi'],
  ['BJ', 'Bénin', 'Benin'],
  ['BN', 'Brunéi', 'Brunei'],
  ['BO', 'Bolivie', 'Bolivia'],
  ['BR', 'Brésil', 'Brazil'],
  ['BS', 'Bahamas', 'Bahamas'],
  ['BT', 'Bhoutan', 'Bhutan'],
  ['BW', 'Botswana', 'Botswana'],
  ['BY', 'Biélorussie', 'Belarus'],
  ['BZ', 'Belize', 'Belize'],
  ['CA', 'Canada', 'Canada'],
  ['CD', 'République démocratique du Congo', 'DR Congo'],
  ['CF', 'République centrafricaine', 'Central African Republic'],
  ['CG', 'Congo', 'Congo'],
  ['CH', 'Suisse', 'Switzerland'],
  ['CI', "Côte d'Ivoire", 'Ivory Coast'],
  ['CL', 'Chili', 'Chile'],
  ['CM', 'Cameroun', 'Cameroon'],
  ['CN', 'Chine', 'China'],
  ['CO', 'Colombie', 'Colombia'],
  ['CR', 'Costa Rica', 'Costa Rica'],
  ['CU', 'Cuba', 'Cuba'],
  ['CV', 'Cap-Vert', 'Cape Verde'],
  ['CY', 'Chypre', 'Cyprus'],
  ['CZ', 'Tchéquie', 'Czechia'],
  ['DE', 'Allemagne', 'Germany'],
  ['DJ', 'Djibouti', 'Djibouti'],
  ['DK', 'Danemark', 'Denmark'],
  ['DM', 'Dominique', 'Dominica'],
  ['DO', 'République dominicaine', 'Dominican Republic'],
  ['DZ', 'Algérie', 'Algeria'],
  ['EC', 'Équateur', 'Ecuador'],
  ['EE', 'Estonie', 'Estonia'],
  ['EG', 'Égypte', 'Egypt'],
  ['ER', 'Érythrée', 'Eritrea'],
  ['ES', 'Espagne', 'Spain'],
  ['ET', 'Éthiopie', 'Ethiopia'],
  ['FI', 'Finlande', 'Finland'],
  ['FJ', 'Fidji', 'Fiji'],
  ['FM', 'Micronésie', 'Micronesia'],
  ['FR', 'France', 'France'],
  ['GA', 'Gabon', 'Gabon'],
  ['GB', 'Royaume-Uni', 'United Kingdom'],
  ['GD', 'Grenade', 'Grenada'],
  ['GE', 'Géorgie', 'Georgia'],
  ['GH', 'Ghana', 'Ghana'],
  ['GM', 'Gambie', 'Gambia'],
  ['GN', 'Guinée', 'Guinea'],
  ['GQ', 'Guinée équatoriale', 'Equatorial Guinea'],
  ['GR', 'Grèce', 'Greece'],
  ['GT', 'Guatemala', 'Guatemala'],
  ['GW', 'Guinée-Bissau', 'Guinea-Bissau'],
  ['GY', 'Guyana', 'Guyana'],
  ['HN', 'Honduras', 'Honduras'],
  ['HR', 'Croatie', 'Croatia'],
  ['HT', 'Haïti', 'Haiti'],
  ['HU', 'Hongrie', 'Hungary'],
  ['ID', 'Indonésie', 'Indonesia'],
  ['IE', 'Irlande', 'Ireland'],
  ['IL', 'Israël', 'Israel'],
  ['IN', 'Inde', 'India'],
  ['IQ', 'Irak', 'Iraq'],
  ['IR', 'Iran', 'Iran'],
  ['IS', 'Islande', 'Iceland'],
  ['IT', 'Italie', 'Italy'],
  ['JM', 'Jamaïque', 'Jamaica'],
  ['JO', 'Jordanie', 'Jordan'],
  ['JP', 'Japon', 'Japan'],
  ['KE', 'Kenya', 'Kenya'],
  ['KG', 'Kirghizistan', 'Kyrgyzstan'],
  ['KH', 'Cambodge', 'Cambodia'],
  ['KI', 'Kiribati', 'Kiribati'],
  ['KM', 'Comores', 'Comoros'],
  ['KN', 'Saint-Kitts-et-Nevis', 'Saint Kitts and Nevis'],
  ['KP', 'Corée du Nord', 'North Korea'],
  ['KR', 'Corée du Sud', 'South Korea'],
  ['KW', 'Koweït', 'Kuwait'],
  ['KZ', 'Kazakhstan', 'Kazakhstan'],
  ['LA', 'Laos', 'Laos'],
  ['LB', 'Liban', 'Lebanon'],
  ['LC', 'Sainte-Lucie', 'Saint Lucia'],
  ['LI', 'Liechtenstein', 'Liechtenstein'],
  ['LK', 'Sri Lanka', 'Sri Lanka'],
  ['LR', 'Libéria', 'Liberia'],
  ['LS', 'Lesotho', 'Lesotho'],
  ['LT', 'Lituanie', 'Lithuania'],
  ['LU', 'Luxembourg', 'Luxembourg'],
  ['LV', 'Lettonie', 'Latvia'],
  ['LY', 'Libye', 'Libya'],
  ['MA', 'Maroc', 'Morocco'],
  ['MC', 'Monaco', 'Monaco'],
  ['MD', 'Moldavie', 'Moldova'],
  ['ME', 'Monténégro', 'Montenegro'],
  ['MG', 'Madagascar', 'Madagascar'],
  ['MH', 'Îles Marshall', 'Marshall Islands'],
  ['MK', 'Macédoine du Nord', 'North Macedonia'],
  ['ML', 'Mali', 'Mali'],
  ['MM', 'Birmanie', 'Myanmar'],
  ['MN', 'Mongolie', 'Mongolia'],
  ['MR', 'Mauritanie', 'Mauritania'],
  ['MT', 'Malte', 'Malta'],
  ['MU', 'Maurice', 'Mauritius'],
  ['MV', 'Maldives', 'Maldives'],
  ['MW', 'Malawi', 'Malawi'],
  ['MX', 'Mexique', 'Mexico'],
  ['MY', 'Malaisie', 'Malaysia'],
  ['MZ', 'Mozambique', 'Mozambique'],
  ['NA', 'Namibie', 'Namibia'],
  ['NE', 'Niger', 'Niger'],
  ['NG', 'Nigéria', 'Nigeria'],
  ['NI', 'Nicaragua', 'Nicaragua'],
  ['NL', 'Pays-Bas', 'Netherlands'],
  ['NO', 'Norvège', 'Norway'],
  ['NP', 'Népal', 'Nepal'],
  ['NR', 'Nauru', 'Nauru'],
  ['NZ', 'Nouvelle-Zélande', 'New Zealand'],
  ['OM', 'Oman', 'Oman'],
  ['PA', 'Panama', 'Panama'],
  ['PE', 'Pérou', 'Peru'],
  ['PG', 'Papouasie-Nouvelle-Guinée', 'Papua New Guinea'],
  ['PH', 'Philippines', 'Philippines'],
  ['PK', 'Pakistan', 'Pakistan'],
  ['PL', 'Pologne', 'Poland'],
  ['PS', 'Palestine', 'Palestine'],
  ['PT', 'Portugal', 'Portugal'],
  ['PW', 'Palaos', 'Palau'],
  ['PY', 'Paraguay', 'Paraguay'],
  ['QA', 'Qatar', 'Qatar'],
  ['RO', 'Roumanie', 'Romania'],
  ['RS', 'Serbie', 'Serbia'],
  ['RU', 'Russie', 'Russia'],
  ['RW', 'Rwanda', 'Rwanda'],
  ['SA', 'Arabie saoudite', 'Saudi Arabia'],
  ['SB', 'Îles Salomon', 'Solomon Islands'],
  ['SC', 'Seychelles', 'Seychelles'],
  ['SD', 'Soudan', 'Sudan'],
  ['SE', 'Suède', 'Sweden'],
  ['SG', 'Singapour', 'Singapore'],
  ['SI', 'Slovénie', 'Slovenia'],
  ['SK', 'Slovaquie', 'Slovakia'],
  ['SL', 'Sierra Leone', 'Sierra Leone'],
  ['SM', 'Saint-Marin', 'San Marino'],
  ['SN', 'Sénégal', 'Senegal'],
  ['SO', 'Somalie', 'Somalia'],
  ['SR', 'Suriname', 'Suriname'],
  ['SS', 'Soudan du Sud', 'South Sudan'],
  ['ST', 'Sao Tomé-et-Principe', 'Sao Tome and Principe'],
  ['SV', 'Salvador', 'El Salvador'],
  ['SY', 'Syrie', 'Syria'],
  ['SZ', 'Eswatini', 'Eswatini'],
  ['TD', 'Tchad', 'Chad'],
  ['TG', 'Togo', 'Togo'],
  ['TH', 'Thaïlande', 'Thailand'],
  ['TJ', 'Tadjikistan', 'Tajikistan'],
  ['TL', 'Timor oriental', 'Timor-Leste'],
  ['TM', 'Turkménistan', 'Turkmenistan'],
  ['TN', 'Tunisie', 'Tunisia'],
  ['TO', 'Tonga', 'Tonga'],
  ['TR', 'Turquie', 'Turkey'],
  ['TT', 'Trinité-et-Tobago', 'Trinidad and Tobago'],
  ['TV', 'Tuvalu', 'Tuvalu'],
  ['TW', 'Taïwan', 'Taiwan'],
  ['TZ', 'Tanzanie', 'Tanzania'],
  ['UA', 'Ukraine', 'Ukraine'],
  ['UG', 'Ouganda', 'Uganda'],
  ['US', 'États-Unis', 'United States'],
  ['UY', 'Uruguay', 'Uruguay'],
  ['UZ', 'Ouzbékistan', 'Uzbekistan'],
  ['VA', 'Vatican', 'Vatican City'],
  ['VC', 'Saint-Vincent-et-les-Grenadines', 'Saint Vincent and the Grenadines'],
  ['VE', 'Venezuela', 'Venezuela'],
  ['VN', 'Viêt Nam', 'Vietnam'],
  ['VU', 'Vanuatu', 'Vanuatu'],
  ['WS', 'Samoa', 'Samoa'],
  ['XK', 'Kosovo', 'Kosovo'],
  ['YE', 'Yémen', 'Yemen'],
  ['ZA', 'Afrique du Sud', 'South Africa'],
  ['ZM', 'Zambie', 'Zambia'],
  ['ZW', 'Zimbabwe', 'Zimbabwe'],
];

const EN_BY_CODE = new Map(COUNTRIES.map(([code, , en]) => [code, en]));
const EN_BY_FRENCH_NAME = new Map<string, string>([
  ...COUNTRIES.map(([, fr, en]) => [fr, en] as const),
  // Autres noms français courants des mêmes pays.
  ['Congo-Brazzaville', 'Congo'],
  ['RD Congo', 'DR Congo'],
  ['République tchèque', 'Czechia'],
]);

/** Noms posés par le serveur (`org_continent`). */
const CONTINENTS_EN: Record<string, string> = {
  Europe: 'Europe',
  Afrique: 'Africa',
  Asie: 'Asia',
  'Amérique du Nord': 'North America',
  'Amérique du Sud': 'South America',
  Océanie: 'Oceania',
};

const english = (lang: string) => lang.toLowerCase().startsWith('en');

/** Nom du pays dans la langue ; un nom français personnalisé absent de la table reste tel quel. */
export function countryDisplayName(country: CountryLike, lang: string): string {
  if (!english(lang)) return country.name;
  const nameEn = country.nameEn?.trim();
  const byName = EN_BY_FRENCH_NAME.get(country.name.trim());
  // `nameEn` égal au nom français : l'ancienne page Pays du web recopiait le français quand le champ restait vide.
  if (nameEn) return nameEn === country.name.trim() ? byName ?? nameEn : nameEn;
  return EN_BY_CODE.get((country.code ?? '').toUpperCase()) || byName || country.name;
}

export function continentDisplayName(name: string, lang: string): string {
  return english(lang) ? CONTINENTS_EN[name] ?? name : name;
}

/** Nom d'un nœud de l'arbre : seules les nations se traduisent, tout autre nom est propre au ministère. */
export function nodeDisplayName(level: string, name: string, lang: string): string {
  return level === 'COUNTRY' ? countryDisplayName({ name }, lang) : name;
}

/** Options d'une liste de pays : nom et tri dans la langue, recherche dans les deux (RG-RHO-34). */
export function countryOptions<T extends CountryLike>(countries: readonly T[], lang: string): (T & { search: string })[] {
  return countries
    .map((c) => ({ ...c, name: countryDisplayName(c, lang), search: `${c.name} ${countryDisplayName(c, 'en')}` }))
    .sort((a, b) => a.name.localeCompare(b.name, lang));
}
