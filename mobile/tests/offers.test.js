const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot, resetPhone, disk, ROOT } = require('./support/register');

beforeEach(resetPhone);

const start = (server = () => null) => {
  boot(server);
  return require('@/services/offersSwitch');
};
const denied = { response: { status: 403, data: { error: 'MODULE_ACCESS_DENIED', details: { moduleCode: 'HIERARCHIE_SUIVI', nodeId: null, canSubscribe: true } } } };

test('jamais de réponse ni de valeur gardée : rien n’est verrouillé', async () => {
  const s = start();
  await s.loadOffersSwitch();
  assert.equal(s.offersEnabled(), false);
});

test('la dernière valeur reçue survit à un redémarrage hors ligne', async () => {
  let s = start();
  s.applyOffersFromResponse({ offersEnabled: true });
  await null;
  s = start();
  await s.loadOffersSwitch();
  assert.equal(s.offersEnabled(), true);
});

test('serveur antérieur (champ absent) : les offres existent', () => {
  const s = start();
  s.applyOffersFromResponse({ whatsappNumber: 'x' });
  assert.equal(s.offersEnabled(), true);
});

test('la valeur gardée n’écrase pas une réponse déjà reçue', async () => {
  disk.async.set('shephr.offersEnabled', 'true');
  const s = start();
  s.applyOffersFromResponse({ offersEnabled: false });
  await s.loadOffersSwitch();
  assert.equal(s.offersEnabled(), false);
});

test('coupure : prévient une fois (paquets à recharger), même apprise avant l’abonnement', () => {
  const s = start();
  let n = 0;
  s.applyOffersFromResponse({ offersEnabled: false });
  s.onOffersOpened(() => n++);
  assert.equal(n, 1);
  s.applyOffersFromResponse({ offersEnabled: false });
  assert.equal(n, 1);
  s.applyOffersFromResponse({ offersEnabled: true });
  s.applyOffersFromResponse({ offersEnabled: false });
  assert.equal(n, 2);
});

test('/api/app/contact et /me portent l’interrupteur', async () => {
  const s = start((req) => ({ status: 200, data: { offersEnabled: req.url === '/api/church/auth/me' } }));
  await require('@/services/authApi').fetchMe();
  assert.equal(s.offersEnabled(), true);
  await require('@/services/contactApi').loadContactSettings();
  assert.equal(s.offersEnabled(), false);
});

test('un 403 d’offre n’est un verrou que si les offres sont actives', () => {
  const s = start();
  const { hierarchyAccessDenied } = require('@/services/entitlementsApi');
  s.applyOffersFromResponse({ offersEnabled: true });
  assert.ok(hierarchyAccessDenied(denied));
  s.applyOffersFromResponse({ offersEnabled: false });
  assert.equal(hierarchyAccessDenied(denied), null);
});

test('villes gardées comme verrouillées : ouvertes dès que les offres sont coupées, reverrouillées sinon', () => {
  const s = start();
  const { mergeCities } = require('@/utils/cityFollowUp');
  const stale = [{ localityId: 'v', name: 'Yaoundé', entitled: false, unitCount: 3 }];
  s.applyOffersFromResponse({ offersEnabled: true });
  assert.equal(mergeCities(stale, stale, stale)[0].studyEntitled, false);
  s.applyOffersFromResponse({ offersEnabled: false });
  const [c] = mergeCities(stale, stale, stale);
  assert.ok(c.studyEntitled && c.journalEntitled && c.teachingEntitled);
});

test('paquet hors ligne : toutes les assemblées dirigées, même au-delà de 5', async () => {
  const units = [...Array(4)].map((_, i) => ({ id: `lu-${i}`, name: `L${i}`, free: true, canWrite: false }))
    .concat([...Array(7)].map((_, i) => ({ id: `led-${i}`, name: `D${i}`, free: true, canWrite: true })));
  start();
  const { packUnits } = require('@/services/offline/assemblyPack');
  assert.deepEqual(packUnits(units).map((u) => u.id), units.slice(4).map((u) => u.id));
});

test('mot de passe provisoire : codes du serveur', () => {
  start();
  const { isPasswordChangeRequired, firstPasswordErrorMessage } = require('@/utils/firstPasswordErrors');
  const err = (status, error, headers) => ({ response: { status, data: { error }, headers } });
  assert.equal(isPasswordChangeRequired(err(422, 'PASSWORD_CHANGE_REQUIRED')), true);
  assert.equal(isPasswordChangeRequired(err(422, 'ACCOUNT_INACTIVE')), false);
  const t = (k, o) => (o ? `${k}:${JSON.stringify(o)}` : k);
  assert.equal(firstPasswordErrorMessage({}, t), 'auth.networkRequired');
  assert.equal(firstPasswordErrorMessage(err(401, 'Unauthorized'), t), 'auth.firstPassword.errors.INVALID_CREDENTIALS');
  assert.equal(firstPasswordErrorMessage(err(422, 'PASSWORD_UNCHANGED'), t), 'auth.firstPassword.errors.PASSWORD_UNCHANGED');
  assert.match(firstPasswordErrorMessage(err(429, 'RATE_LIMITED', { 'retry-after': '600' }), t), /"minutes":10/);
});

test('textes : mêmes clés en français et en anglais', () => {
  const keys = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`]));
  const read = (l) => keys(JSON.parse(fs.readFileSync(path.join(ROOT, `utils/i18n/locales/${l}.json`), 'utf8'))).sort();
  assert.deepEqual(read('fr'), read('en'));
});
