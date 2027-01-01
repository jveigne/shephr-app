/** JP 30/12 — retour de Rhoda (contrat 30_12_2026/02) : pays, vocabulaire, mes dons, Gift Aid, don d'un invité. */
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot, resetPhone, disk, ROOT } = require('./support/register');

beforeEach(resetPhone);

const locale = (l) => JSON.parse(fs.readFileSync(path.join(ROOT, `utils/i18n/locales/${l}.json`), 'utf8'));
const leaves = (o, p = '') =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? leaves(v, `${p}${k}.`) : [[p + k, String(v)]]));

test('pays : anglais du serveur, sinon déduit du code ou du nom, sinon nom d’origine ; français inchangé', () => {
  const { countryDisplayName: name, nodeDisplayName, continentDisplayName } = require('@/utils/countries');
  assert.equal(name({ name: 'Royaume-Uni', nameEn: 'UK', code: 'GB' }, 'en'), 'UK');
  assert.equal(name({ name: 'Angleterre', code: 'gb' }, 'en'), 'United Kingdom');
  assert.equal(name({ name: 'Royaume-Uni' }, 'en-GB'), 'United Kingdom');
  assert.equal(name({ name: 'Allemagne', nameEn: ' ' }, 'en'), 'Germany');
  assert.equal(name({ name: 'Pays inventé' }, 'en'), 'Pays inventé');
  // Nom français recopié dans `nameEn` par l'ancienne page Pays du web.
  assert.equal(name({ name: 'Royaume-Uni', nameEn: 'Royaume-Uni', code: 'GB' }, 'en'), 'United Kingdom');
  assert.equal(name({ name: 'Pays inventé', nameEn: 'Pays inventé', code: 'GB' }, 'en'), 'Pays inventé');
  assert.equal(name({ name: 'France', nameEn: 'France' }, 'en'), 'France');
  assert.equal(name({ name: 'Royaume-Uni', nameEn: 'United Kingdom' }, 'fr'), 'Royaume-Uni');
  assert.equal(nodeDisplayName('COUNTRY', 'Cameroun', 'en'), 'Cameroon');
  assert.equal(nodeDisplayName('UNIT', 'Cameroun', 'en'), 'Cameroun');
  assert.equal(continentDisplayName('Afrique', 'en'), 'Africa');
  assert.equal(continentDisplayName('Afrique', 'fr'), 'Afrique');
});

test('liste de pays : triée dans la langue, cherchable dans les deux, identifiant intact', () => {
  const { countryOptions } = require('@/utils/countries');
  const list = [{ id: '1', name: 'Royaume-Uni' }, { id: '2', name: 'Allemagne' }, { id: '3', name: 'Cameroun' }];
  assert.deepEqual(countryOptions(list, 'en').map((o) => [o.id, o.name]), [
    ['3', 'Cameroon'], ['2', 'Germany'], ['1', 'United Kingdom'],
  ]);
  assert.deepEqual(countryOptions(list, 'fr').map((o) => o.name), ['Allemagne', 'Cameroun', 'Royaume-Uni']);
  assert.match(countryOptions(list, 'en')[1].search, /Allemagne/);
  assert.match(countryOptions(list, 'fr')[0].search, /Germany/);
  assert.equal(list[0].name, 'Royaume-Uni');
});

test('textes anglais : ni « assembly », ni « region », ni « record a gift », ni « does not exist »', () => {
  const bad = leaves(locale('en')).filter(([, v]) => /assembl|\bregions?\b|record a gift|does not exist/i.test(v));
  assert.deepEqual(bad, []);
});

test('verset de la déclaration : textes exacts du domaine public, avec leur référence', () => {
  const { declare: fr } = locale('fr');
  const { declare: en } = locale('en');
  assert.equal(en.scripture, 'Bring ye all the tithes into the storehouse, that there may be meat in mine house, and prove me now herewith, saith the LORD of hosts, if I will not open you the windows of heaven, and pour you out a blessing, that there shall not be room enough to receive it.');
  assert.match(en.scriptureRef, /Malachi 3:10.*King James/);
  assert.match(fr.scripture, /^Apportez à la maison du trésor toutes les dîmes,/);
  assert.match(fr.scriptureRef, /Malachie 3:10.*Segond.*1910/);
});

test('accueil : le résumé ne demande que MES dons', async () => {
  const seen = [];
  boot((req) => (seen.push(req), { status: 200, data: {} }));
  await require('@/services/statsApi').getMySummary();
  assert.equal(seen[0].url, '/api/church/donations/stats/summary');
  assert.deepEqual(seen[0].params, { mine: true });
});

test('« Pas maintenant » : plus de fenêtre pendant 30 jours, compte par compte, aucune donnée gardée', async () => {
  boot(() => null);
  const g = require('@/services/giftAidApi');
  const day = 24 * 3600 * 1000;
  assert.equal(await g.mayPromptGiftAid('u1', 100 * day), true);
  await g.rememberGiftAidRefusal('u1', 100 * day);
  assert.equal(await g.mayPromptGiftAid('u1', 129 * day), false);
  assert.equal(await g.mayPromptGiftAid('u1', 131 * day), true);
  assert.equal(await g.mayPromptGiftAid('u2', 101 * day), true);
  assert.deepEqual([...disk.async.entries()].filter(([k]) => /giftAid/.test(k)), [
    ['shephr.giftAid.dismissed.u1', String(100 * day)],
  ]);
});

test('accord Gift Aid : champs nettoyés, langue lue, quatre champs obligatoires', () => {
  boot(() => null);
  const { giftAidRequest, donorComplete } = require('@/services/giftAidApi');
  const donor = { title: ' ', firstName: ' Ann ', lastName: 'Lee', addressLine1: '1 High St', postcode: ' sw1a1aa ' };
  assert.equal(donorComplete(donor), true);
  assert.equal(donorComplete({ ...donor, postcode: ' ' }), false);
  assert.deepEqual(giftAidRequest(donor, { textVersion: 'V1', charityName: 'Charity A' }, 'en'), {
    accepted: true, textVersion: 'V1', charityName: 'Charity A', language: 'en', title: null,
    firstName: 'Ann', lastName: 'Lee', addressLine1: '1 High St', postcode: 'sw1a1aa',
  });
});

test('exports de dons : un seul fichier à la fois, dans son dossier, effacé par la purge ; rien d’autre n’est touché', async () => {
  const sharing = require('expo-sharing');
  const { isAvailableAsync, shareAsync } = sharing;
  const { Platform } = require('react-native');
  const exportsOnDisk = () => [...disk.files.keys()].filter((k) => k.includes('donation-exports'));
  const params = (from) => ({ from, to: '2026-12-31', countryId: 'gb' });
  try {
    boot(() => ({ status: 200, data: new ArrayBuffer(4) }));
    disk.files.set('cache/lecteur.pdf', 'pdf');
    const { downloadGiftAidExport } = require('@/services/statsApi');
    const { purgeExportFiles } = require('@/services/exportFiles');

    sharing.isAvailableAsync = async () => false;
    await assert.rejects(downloadGiftAidExport(params('2026-01-01')), /SHARING_UNAVAILABLE/);
    assert.deepEqual(exportsOnDisk(), []);

    let shared = [];
    sharing.isAvailableAsync = async () => true;
    sharing.shareAsync = async (uri) => void shared.push([uri, disk.files.has(uri)]);
    await downloadGiftAidExport(params('2026-01-01'));
    assert.deepEqual(shared, [['cache/donation-exports/gift-aid-2026-01-01-2026-12-31.csv', true]]);
    assert.deepEqual(exportsOnDisk(), []); // iOS : effacé dès la feuille refermée

    Platform.OS = 'android';
    await downloadGiftAidExport(params('2026-01-01'));
    await downloadGiftAidExport(params('2026-07-01'));
    assert.deepEqual(exportsOnDisk(), ['cache/donation-exports/gift-aid-2026-07-01-2026-12-31.csv']);
    purgeExportFiles();
    assert.deepEqual(exportsOnDisk(), []);
    assert.ok(disk.files.has('cache/lecteur.pdf'));
  } finally {
    Platform.OS = 'ios';
    Object.assign(sharing, { isAvailableAsync, shareAsync });
  }
});
