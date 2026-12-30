const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { boot, resetPhone, disk } = require('./support/register');

const ALICE = 'aaaaaaaa-0000-0000-0000-000000000001';
const BOB = 'bbbbbbbb-0000-0000-0000-000000000002';
const UNIT = 'cccccccc-0000-0000-0000-000000000003';

let app = null;

/** Application lancée, module de la Vie d'assemblée branché ; `server` peut être changé en cours de route. */
function start(server) {
  let handler = server;
  const phone = boot((req) => handler(req));
  require('@/services/offline/assembly');
  app = {
    ...phone,
    session: require('@/services/offline/session'),
    outbox: require('@/services/offline/outbox'),
    owned: require('@/services/offline/ownedStore'),
    local: require('@/services/offline/assemblyLocal'),
    setServer: (h) => (handler = h),
    posts: () => phone.requests.filter((r) => r.method === 'post' && r.url.endsWith('/meetings')),
  };
  return app;
}

const signIn = (user, token = `token-${user}`) => app.session.claimOffline(user, token);

async function signOut(user) {
  app.session.releaseOffline();
  await app.session.purgeOfflineOnLogout(user);
}

function report(date = '2026-12-20', notes = 'louange') {
  return app.local.saveLocalMeeting({
    localClientId: null,
    serverId: null,
    unitId: UNIT,
    unitName: 'Bastos',
    state: { meetingDate: date, breadBreaking: true, attendeeIds: [ALICE], moduleId: null, chapterIds: [], guestRefs: [], notes, prayerTopics: 'secret' },
    baseUpdatedAt: null,
    prayerTopicsVisible: true,
    guestLabels: {},
    attendeeNames: {},
  });
}

const accept = (req) => {
  if (req.method === 'post' && req.url.endsWith('/meetings')) {
    return {
      status: 201,
      data: {
        id: 'server-1', unitId: UNIT, unitName: 'Bastos', meetingDate: req.body.meetingDate, breadBreaking: true, attendees: [],
        guests: [], chapters: [], moduleId: null, notes: req.body.notes, prayerTopicsVisible: true, canWrite: true,
        createdAt: '2026-12-29T10:00:00Z', updatedAt: '2026-12-29T10:00:00Z',
      },
    };
  }
  return { status: 404, data: { error: 'RESOURCE_NOT_FOUND' } };
};
const refuse = (status, data) => () => ({ status, data });
const offline = () => null;

beforeEach(resetPhone);
afterEach(() => app?.session.releaseOffline()); // aucune minuterie ne reste

test('deux personnes, un téléphone : le CR de l’une attend, intact, et ne part jamais sous le nom de l’autre', async () => {
  start(offline);
  await signIn(ALICE);
  const clientId = await report();
  await app.owned.writeOwned(ALICE, 'assembly.units', [{ id: UNIT }]);
  await signOut(ALICE);

  start(accept);
  assert.equal(await app.session.pendingWritesOnPhone(), true, 'écran de connexion : des saisies attendent');
  await signIn(BOB);
  await app.outbox.flushOutbox();
  assert.equal(app.requests.length, 0, 'rien n’est envoyé sous Bob');
  assert.equal(app.outbox.getOutboxSnapshot().pending.length, 0, 'Bob ne voit pas la file d’Alice');
  assert.equal(await app.owned.readOwned(ALICE, 'assembly.local'), null, 'ni son contenu');
  assert.equal(app.local.findLocalMeeting(clientId), undefined);
  assert.ok(![...disk.files.keys()].some((k) => k.endsWith(`${ALICE}/assembly.units.json`)), 'les caches d’Alice sont partis');
  await signOut(BOB);

  start(accept);
  await signIn(ALICE, 'nouveau-jeton');
  await app.outbox.flushOutbox();
  assert.equal(app.posts().length, 1);
  assert.equal(app.posts()[0].token, 'nouveau-jeton');
  assert.equal(app.posts()[0].body.clientId, clientId, 'même identifiant : le serveur reconnaît un rejeu');
  assert.equal(app.posts()[0].body.notes, 'louange');
  assert.equal(app.outbox.getOutboxSnapshot().pending.length, 0);
});

test('changement de compte sans déconnexion (session expirée) : la file du premier est gardée', async () => {
  start(offline);
  await signIn(ALICE);
  await report();
  app.session.releaseOffline(); // `applySession` d’un autre compte
  await signIn(BOB);
  app.session.releaseOffline();
  app.setServer(accept);
  await signIn(ALICE);
  await app.outbox.flushOutbox();
  assert.deepEqual(app.posts().map((r) => r.token), [`token-${ALICE}`]);
});

test('supprimer son compte efface ses saisies, pas celles d’un autre', async () => {
  start(offline);
  await signIn(ALICE);
  await report();
  await signOut(ALICE);
  await signIn(BOB);
  await report();
  await signOut(BOB);
  await app.session.purgeOfflineAccount(BOB);
  const files = [...disk.files.keys()];
  assert.ok(!files.some((k) => k.includes(BOB) && !k.endsWith('owner.json')));
  assert.ok(files.some((k) => k.endsWith(`${ALICE}/outbox.json`)));
});

for (const [name, response] of [
  ['401', { status: 401, data: null }],
  ['403 sans code (jeton révoqué)', { status: 403, data: { error: 'Forbidden' } }],
]) {
  test(`mot de passe réinitialisé, ${name} : rien n’est perdu, l’envoi reprend avec le nouveau jeton`, async () => {
    start(refuse(response.status, response.data));
    await signIn(ALICE, 'ancien');
    await report();
    assert.equal(await app.outbox.flushOutbox(), 'stopped');
    let snap = app.outbox.getOutboxSnapshot();
    assert.equal(snap.pending.length, 1);
    assert.equal(snap.rejected.length, 0);
    assert.equal(snap.sessionExpired, true);

    app.session.releaseOffline();
    app.setServer(accept);
    await signIn(ALICE, 'nouveau');
    await app.outbox.flushOutbox();
    snap = app.outbox.getOutboxSnapshot();
    assert.equal(snap.pending.length, 0);
    assert.equal(snap.sessionExpired, false);
    assert.equal(app.posts().at(-1).token, 'nouveau');
  });
}

const CLOSED = {
  error: 'ASSEMBLY_CLOSED_ON_DATE',
  message: 'fermée',
  details: { assemblyId: UNIT, status: 'FERMEE', effectiveDate: '2026-12-15' },
};

test('assemblée fermée avant la réunion : gardé avec la date, jamais rejoué seul, repart une fois la date corrigée', async () => {
  start((req) => (req.body?.meetingDate > '2026-12-15' ? { status: 422, data: CLOSED } : accept(req)));
  await signIn(ALICE);
  const clientId = await report('2026-12-20');
  await app.outbox.flushOutbox();
  await app.outbox.flushOutbox();
  assert.equal(app.posts().length, 1, 'pas de boucle');
  const m = app.local.findLocalMeeting(clientId);
  assert.equal(m.rejected.details.effectiveDate, '2026-12-15');
  assert.equal(m.state.notes, 'louange', 'contenu lisible');

  const { offlineFailureReason } = require('@/utils/offlineErrors');
  const i18n = require('@/utils/i18n/i18n').default;
  const reason = offlineFailureReason(m.rejected, (k, o) => i18n.t(k, o), 'assembly.meeting');
  assert.match(reason, /fermée depuis le 15\/12\/2026/);

  await app.local.saveLocalMeeting({
    localClientId: clientId, serverId: null, unitId: UNIT, unitName: 'Bastos', state: { ...m.state, meetingDate: '2026-12-14' },
    baseUpdatedAt: null, prayerTopicsVisible: true, guestLabels: {}, attendeeNames: {},
  });
  await app.outbox.flushOutbox();
  assert.equal(app.posts().at(-1).body.meetingDate, '2026-12-14');
  const snap = app.outbox.getOutboxSnapshot();
  assert.equal(snap.pending.length + snap.rejected.length, 0);
});

test('CR fait avant la fermeture et reçu après : accepté', async () => {
  start((req) => (req.body?.meetingDate > '2026-12-15' ? { status: 422, data: CLOSED } : accept(req)));
  await signIn(ALICE);
  await report('2026-12-15');
  await app.outbox.flushOutbox();
  assert.equal(app.outbox.getOutboxSnapshot().pending.length, 0);
  assert.equal(app.outbox.getOutboxSnapshot().rejected.length, 0);
});

test('dirigeant remplacé : le CR reste sur le téléphone, même après 40 jours et un redémarrage', async () => {
  start(refuse(403, { error: 'UNAUTHORIZED_ACCESS', message: 'non' }));
  await signIn(ALICE);
  const clientId = await report();
  await app.outbox.flushOutbox();
  assert.equal(app.local.findLocalMeeting(clientId).rejected.code, 'UNAUTHORIZED_ACCESS');
  app.session.releaseOffline();

  const realNow = Date.now;
  Date.now = () => realNow() + 40 * 24 * 3_600_000;
  try {
    start(offline);
    await signIn(ALICE);
    const m = app.local.findLocalMeeting(clientId);
    assert.equal(m?.state.notes, 'louange');
    assert.equal(app.outbox.getOutboxSnapshot().rejected.length, 1);
    const { offlineFailureReason } = require('@/utils/offlineErrors');
    const i18n = require('@/utils/i18n/i18n').default;
    assert.match(offlineFailureReason(m.rejected, (k, o) => i18n.t(k, o), 'assembly.meeting'), /plus dirigeant de cette assemblée/);
  } finally {
    Date.now = realNow;
  }
});

for (const [name, server] of [
  ['réseau coupé', offline],
  ['429', refuse(429, { error: 'RATE_LIMITED' })],
  ['503', refuse(503, { error: 'SERVICE_UNAVAILABLE' })],
]) {
  test(`${name} : le CR attend et repartira`, async () => {
    start(server);
    await signIn(ALICE);
    await report();
    assert.equal(await app.outbox.flushOutbox(), 'stopped');
    assert.equal(app.outbox.getOutboxSnapshot().pending.length, 1);
    assert.equal(app.outbox.getOutboxSnapshot().rejected.length, 0);
    assert.equal(app.outbox.getOutboxSnapshot().sessionExpired, false);
  });
}

test('déclaration d’action refusée à cette date : la date corrigée repart sous le même identifiant', async () => {
  start((req) => (req.body?.eventDate > '2026-12-15' ? { status: 422, data: CLOSED } : { status: 201, data: { id: 'e1', clientId: req.body?.clientId, eventDate: req.body?.eventDate } }));
  require('@/services/offline/events');
  const events = require('@/services/offline/eventsLocal');
  await signIn(ALICE);
  const clientId = 'dddddddd-0000-4000-8000-000000000004';
  await events.queueEventCreate({
    request: { clientId, typeId: 't', scopeLevel: 'UNIT', scopeId: UNIT, eventDate: '2026-12-20', status: 'DONE' },
    typeName: 'Porte-à-porte', typeNameEn: null, evangelism: true, scopeName: 'Bastos',
  });
  await app.outbox.flushOutbox();
  assert.equal(events.getEventsLocal().creates[clientId].rejected.code, 'ASSEMBLY_CLOSED_ON_DATE');
  await events.resendEventLocal(clientId, '2026-12-10');
  await app.outbox.flushOutbox();
  const sent = app.requests.filter((r) => r.method === 'post');
  assert.deepEqual(sent.map((r) => [r.body.clientId, r.body.eventDate]), [[clientId, '2026-12-20'], [clientId, '2026-12-10']]);
  assert.equal(events.getEventsLocal().creates[clientId], undefined);
});
