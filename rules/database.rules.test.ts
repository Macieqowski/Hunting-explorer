// Security rules tests. Run with `npm run test:rules` (starts the Realtime Database
// emulator; needs Java). Not part of `npm test`.

import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { ref, update, get, set, serverTimestamp, type Database } from 'firebase/database';

const PASS = 'test-passphrase';
let env: RulesTestEnvironment;

const db = (uid: string | null) =>
  (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).database() as unknown as Database;

const huntData = (leader: string) => ({
  name: 'Polowanie na dziki',
  date: '2026-12-12',
  start: '08:00',
  end: '15:00',
  place: 'Leśniczówka Borek',
  notes: '',
  leaderUid: leader,
  leaderName: 'Jan Prowadzący',
  status: 'open',
  createdAt: serverTimestamp(),
});

const createHunt = (uid: string, id = 'h1', pass = PASS) =>
  update(ref(db(uid)), {
    [`joins/${id}/${uid}`]: pass,
    [`hunts/${id}`]: huntData(uid),
    [`participants/${id}/${uid}`]: { name: 'Jan Prowadzący', role: 'leader', status: 'confirmed', joinedAt: serverTimestamp() },
    [`userHunts/${uid}/${id}`]: true,
  });

const join = (uid: string, role = 'hunter', pass = PASS, id = 'h1', status = 'registered') =>
  update(ref(db(uid)), {
    [`joins/${id}/${uid}`]: pass,
    [`participants/${id}/${uid}`]: { name: `Osoba ${uid}`, role, status, joinedAt: serverTimestamp() },
    [`userHunts/${uid}/${id}`]: true,
  });

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-hunting',
    database: { rules: readFileSync(new URL('../database.rules.json', import.meta.url), 'utf8') },
  });
});
afterAll(() => env.cleanup());
beforeEach(async () => {
  await env.clearDatabase();
  await env.withSecurityRulesDisabled((ctx) => set(ref(ctx.database() as unknown as Database, 'secret/passphrase'), PASS));
});

describe('passphrase', () => {
  it('cannot be read by anyone', async () => {
    await assertFails(get(ref(db('a'), 'secret/passphrase')));
    await assertFails(get(ref(db(null), 'secret')));
  });
  it('is required to create a hunt', async () => {
    await assertFails(createHunt('lead', 'h1', 'zly'));
    await assertSucceeds(createHunt('lead'));
  });
  it('is required to join', async () => {
    await createHunt('lead');
    await assertFails(join('a', 'hunter', 'zly'));
    await assertSucceeds(join('a', 'hunter'));
  });
  it('joins cannot be read back', async () => {
    await createHunt('lead');
    await assertFails(get(ref(db('lead'), 'joins/h1/lead')));
  });
});

describe('hunts', () => {
  it('need a signed-in user to read', async () => {
    await createHunt('lead');
    await assertFails(get(ref(db(null), 'hunts/h1')));
    await assertSucceeds(get(ref(db('stranger'), 'hunts/h1')));
  });
  it('cannot be listed', async () => {
    await createHunt('lead');
    await assertFails(get(ref(db('stranger'), 'hunts')));
  });
  it('cannot be created for someone else', async () => {
    await assertFails(
      update(ref(db('a')), { 'joins/h1/a': PASS, 'hunts/h1': huntData('b') }),
    );
  });
  it('can only be changed by the leader', async () => {
    await createHunt('lead');
    await join('a');
    await assertFails(update(ref(db('a'), 'hunts/h1'), { status: 'closed' }));
    await assertSucceeds(update(ref(db('lead'), 'hunts/h1'), { status: 'closed' }));
  });
  it('reject bad fields and handing over leadership by rewriting leaderUid', async () => {
    await createHunt('lead');
    await assertFails(update(ref(db('lead'), 'hunts/h1'), { status: 'party' }));
    await assertFails(update(ref(db('lead'), 'hunts/h1'), { start: '25:00' }));
    await assertFails(update(ref(db('lead'), 'hunts/h1'), { leaderUid: 'a' }));
    await assertFails(update(ref(db('lead'), 'hunts/h1'), { extra: 1 }));
  });
  it('can be deleted with all participants by the leader only', async () => {
    await createHunt('lead');
    await join('a');
    await assertFails(update(ref(db('a')), { 'hunts/h1': null, 'participants/h1': null }));
    await assertFails(update(ref(db('lead')), { 'participants/h1': null }));
    await assertSucceeds(update(ref(db('lead')), { 'hunts/h1': null, 'participants/h1': null }));
  });
});

describe('participants', () => {
  beforeEach(() => createHunt('lead'));

  it('are visible only to participants', async () => {
    await assertFails(get(ref(db('stranger'), 'participants/h1')));
    await join('a');
    await assertSucceeds(get(ref(db('a'), 'participants/h1')));
  });
  it('cannot sign up as leader or pre-confirmed', async () => {
    await assertFails(join('a', 'leader'));
    await assertFails(join('a', 'hunter', PASS, 'h1', 'confirmed'));
    await assertSucceeds(join('a', 'beater'));
  });
  it('cannot sign up when registration is closed', async () => {
    await update(ref(db('lead'), 'hunts/h1'), { status: 'closed' });
    await assertFails(join('a'));
  });
  it('cannot sign up to a hunt that does not exist', async () => {
    await assertFails(join('a', 'hunter', PASS, 'nope'));
  });
  it('cannot sign up someone else', async () => {
    await assertFails(
      update(ref(db('a')), { 'joins/h1/a': PASS, 'participants/h1/b': { name: 'Ktoś', role: 'hunter', status: 'registered', joinedAt: serverTimestamp() } }),
    );
  });
  it('can rename themselves but not change role or confirm themselves', async () => {
    await join('a');
    await assertSucceeds(update(ref(db('a'), 'participants/h1/a'), { name: 'Nowe Imię' }));
    await assertFails(update(ref(db('a'), 'participants/h1/a'), { role: 'beater' }));
    await assertFails(update(ref(db('a'), 'participants/h1/a'), { status: 'confirmed' }));
  });
  it('can withdraw, but the leader cannot', async () => {
    await join('a');
    await assertSucceeds(update(ref(db('a')), { 'participants/h1/a': null, 'joins/h1/a': null, 'userHunts/a/h1': null }));
    await assertFails(update(ref(db('lead')), { 'participants/h1/lead': null }));
  });
  it('are managed by the leader: confirm, change role, remove', async () => {
    await join('a');
    await join('b', 'beater');
    await assertSucceeds(update(ref(db('lead'), 'participants/h1/a'), { status: 'confirmed' }));
    await assertSucceeds(update(ref(db('lead'), 'participants/h1/b'), { role: 'hunter' }));
    await assertFails(update(ref(db('lead'), 'participants/h1/b'), { role: 'leader' }));
    await assertFails(update(ref(db('lead'), 'participants/h1/b'), { name: 'Zmienione' }));
    await assertSucceeds(update(ref(db('lead')), { 'participants/h1/b': null }));
  });
  it('cannot manage each other', async () => {
    await join('a');
    await join('b');
    await assertFails(update(ref(db('a'), 'participants/h1/b'), { status: 'confirmed' }));
    await assertFails(update(ref(db('a')), { 'participants/h1/b': null }));
  });
});

describe('userHunts', () => {
  it('are private to each user', async () => {
    await createHunt('lead');
    await assertSucceeds(get(ref(db('lead'), 'userHunts/lead')));
    await assertFails(get(ref(db('a'), 'userHunts/lead')));
    await assertFails(set(ref(db('a'), 'userHunts/lead/h2'), true));
  });
});

describe('hunt district and end time', () => {
  beforeEach(() => createHunt('lead'));
  it('accepts a district and rejects extra fields in it', async () => {
    await assertSucceeds(update(ref(db('lead'), 'hunts/h1'), { district: { id: 123, slug: '14-123', label: 'Obwód nr 123' } }));
    await assertFails(update(ref(db('lead'), 'hunts/h1'), { district: { id: 123, slug: '14-123', label: 'x', extra: 1 } }));
    await assertFails(update(ref(db('lead'), 'hunts/h1'), { district: { id: 'x', slug: '14-123', label: 'x' } }));
  });
  it('records endedAt only together with ending the hunt', async () => {
    await assertFails(update(ref(db('lead'), 'hunts/h1'), { endedAt: serverTimestamp() }));
    await assertSucceeds(update(ref(db('lead'), 'hunts/h1'), { status: 'ended', endedAt: serverTimestamp() }));
    await assertSucceeds(update(ref(db('lead'), 'hunts/h1'), { status: 'live', endedAt: null }));
  });
});

describe('positions and tracks', () => {
  const pos = (role = 'hunter') => ({ lat: 52.1, lng: 21.2, acc: 8, ts: serverTimestamp(), role });
  const share = (uid: string, role = 'hunter', p = 'p1') =>
    update(ref(db(uid)), { [`positions/h1/${uid}`]: pos(role), [`tracks/h1/${uid}/${p}`]: { lat: 52.1, lng: 21.2, ts: serverTimestamp() } });

  beforeEach(async () => {
    await createHunt('lead');
    await join('a');
    await join('b', 'beater');
    await join('c');
    await update(ref(db('lead'), 'participants/h1/a'), { status: 'confirmed' });
    await update(ref(db('lead'), 'participants/h1/b'), { status: 'confirmed' });
  });

  it('can only be shared while the hunt is live', async () => {
    await assertFails(share('a'));
    await update(ref(db('lead'), 'hunts/h1'), { status: 'live' });
    await assertSucceeds(share('a'));
    await update(ref(db('lead'), 'hunts/h1'), { status: 'ended', endedAt: serverTimestamp() });
    await assertFails(share('a', 'hunter', 'p2'));
  });
  it('need a confirmed participant, their own slot and their real role', async () => {
    await update(ref(db('lead'), 'hunts/h1'), { status: 'live' });
    await assertFails(share('c')); // not confirmed
    await assertFails(set(ref(db('a'), 'positions/h1/b'), pos('beater')));
    await assertFails(set(ref(db('a'), 'positions/h1/a'), pos('leader')));
    await assertFails(set(ref(db('a'), 'positions/h1/a'), { ...pos(), lat: 123 }));
    await assertSucceeds(share('b', 'beater'));
    await assertSucceeds(share('lead', 'leader'));
  });
  it('accept the slim record without a role', async () => {
    await update(ref(db('lead'), 'hunts/h1'), { status: 'live' });
    await assertSucceeds(set(ref(db('a'), 'positions/h1/a'), { lat: 52.12346, lng: 21.98765, acc: 8, ts: serverTimestamp() }));
    await assertSucceeds(set(ref(db('a'), 'positions/h1/a'), { lat: 52.12346, lng: 21.98765, ts: serverTimestamp() }));
    await assertFails(set(ref(db('a'), 'positions/h1/a'), { lat: 52.1, ts: serverTimestamp() }));
    await assertFails(set(ref(db('c'), 'positions/h1/c'), { lat: 52.1, lng: 21.2, ts: serverTimestamp() })); // not confirmed
  });
  it('track points cannot be rewritten', async () => {
    await update(ref(db('lead'), 'hunts/h1'), { status: 'live' });
    await share('a');
    await assertFails(set(ref(db('a'), 'tracks/h1/a/p1'), { lat: 50, lng: 20, ts: serverTimestamp() }));
  });
  it('are visible to confirmed participants only', async () => {
    await update(ref(db('lead'), 'hunts/h1'), { status: 'live' });
    await share('a');
    await assertSucceeds(get(ref(db('b'), 'positions/h1')));
    await assertSucceeds(get(ref(db('lead'), 'tracks/h1')));
    await assertFails(get(ref(db('c'), 'positions/h1')));
    await assertFails(get(ref(db('stranger'), 'tracks/h1')));
  });
  it('can be stopped by the owner and cleared by the leader', async () => {
    await update(ref(db('lead'), 'hunts/h1'), { status: 'live' });
    await share('a');
    await share('b', 'beater');
    await assertSucceeds(set(ref(db('a'), 'positions/h1/a'), null));
    await assertFails(set(ref(db('a'), 'positions/h1/b'), null));
    await assertFails(set(ref(db('a'), 'tracks/h1'), null));
    await assertSucceeds(update(ref(db('lead')), { 'positions/h1': null, 'tracks/h1': null }));
  });
  it('are deleted together with the hunt', async () => {
    await update(ref(db('lead'), 'hunts/h1'), { status: 'live' });
    await share('a');
    await assertSucceeds(update(ref(db('lead')), { 'hunts/h1': null, 'participants/h1': null, 'positions/h1': null, 'tracks/h1': null }));
  });
});

describe('drives', () => {
  const plan = { name: 'Miot 1', start: '08:30', end: '09:30', area: '52.1,21.1;52.2,21.1;52.2,21.2' };
  beforeEach(async () => {
    await createHunt('lead');
    await join('a', 'beater');
    await join('c');
    await update(ref(db('lead'), 'participants/h1/a'), { status: 'confirmed' });
  });
  it('are planned by the leader only', async () => {
    await assertSucceeds(set(ref(db('lead'), 'drives/h1/d1'), plan));
    await assertFails(set(ref(db('a'), 'drives/h1/d2'), plan));
    await assertFails(update(ref(db('a'), 'drives/h1/d1'), { name: 'Mój miot' }));
    await assertSucceeds(update(ref(db('lead'), 'drives/h1/d1'), { name: 'Miot pod Borkiem', end: '10:00' }));
  });
  it('need a name, times and an area of at least three corners', async () => {
    await assertFails(set(ref(db('lead'), 'drives/h1/d1'), { ...plan, name: '' }));
    await assertFails(set(ref(db('lead'), 'drives/h1/d1'), { ...plan, start: '8:30' }));
    await assertFails(set(ref(db('lead'), 'drives/h1/d1'), { ...plan, area: '52.1,21.1;52.2,21.1' }));
    await assertFails(set(ref(db('lead'), 'drives/h1/d1'), { ...plan, area: 'x' }));
    await assertFails(set(ref(db('lead'), 'drives/h1/d1'), { ...plan, extra: 1 }));
    await assertFails(set(ref(db('lead'), 'drives/h1/d1'), { name: 'Miot 1', start: '08:30', end: '09:30' }));
  });
  it('are started and ended with the server time', async () => {
    await set(ref(db('lead'), 'drives/h1/d1'), plan);
    await set(ref(db('lead'), 'drives/h1/d2'), { ...plan, name: 'Miot 2' });
    await assertFails(update(ref(db('lead'), 'drives/h1/d1'), { startedAt: 12345 }));
    await assertFails(update(ref(db('lead'), 'drives/h1/d1'), { endedAt: serverTimestamp() })); // not started
    await assertSucceeds(update(ref(db('lead'), 'drives/h1/d1'), { startedAt: serverTimestamp() }));
    await assertFails(update(ref(db('a'), 'drives/h1/d1'), { endedAt: serverTimestamp() }));
    // Starting the next drive ends the running one in the same write.
    await assertSucceeds(update(ref(db('lead')), { 'drives/h1/d1/endedAt': serverTimestamp(), 'drives/h1/d2/startedAt': serverTimestamp(), 'drives/h1/d2/endedAt': null }));
    await assertSucceeds(update(ref(db('lead'), 'drives/h1/d1'), { name: 'Miot 1a' })); // times are kept
  });
  it('are visible to confirmed participants only', async () => {
    await set(ref(db('lead'), 'drives/h1/d1'), plan);
    await assertSucceeds(get(ref(db('a'), 'drives/h1')));
    await assertFails(get(ref(db('c'), 'drives/h1')));
    await assertFails(get(ref(db('stranger'), 'drives/h1')));
  });
  it('are deleted by the leader, also together with the hunt', async () => {
    await set(ref(db('lead'), 'drives/h1/d1'), plan);
    await set(ref(db('lead'), 'drives/h1/d2'), plan);
    await assertFails(set(ref(db('a'), 'drives/h1/d1'), null));
    await assertSucceeds(set(ref(db('lead'), 'drives/h1/d1'), null));
    await assertSucceeds(update(ref(db('lead')), { 'hunts/h1': null, 'participants/h1': null, 'drives/h1': null }));
  });
});

describe('stands', () => {
  const stands = { s000: { n: '1', k: 'zwyzka', lat: 52.1, lng: 21.1 }, s001: { n: 'Ambona', k: 'ambona', lat: 52.2, lng: 21.2, b: true } };
  beforeEach(async () => {
    await createHunt('lead');
    await join('a', 'beater');
    await join('c');
    await update(ref(db('lead'), 'participants/h1/a'), { status: 'confirmed' });
  });
  it('are loaded and replaced by the leader only', async () => {
    await assertSucceeds(set(ref(db('lead'), 'stands/h1'), stands));
    await assertFails(set(ref(db('a'), 'stands/h1'), stands));
    await assertFails(set(ref(db('a'), 'stands/h1/s002'), stands.s000));
    await assertSucceeds(set(ref(db('lead'), 'stands/h1'), { s000: stands.s000 }));
  });
  it('may name their hunting ground', async () => {
    await assertSucceeds(set(ref(db('lead'), 'stands/h1'), { s000: { ...stands.s000, g: 'Dolina' } }));
    await assertFails(set(ref(db('lead'), 'stands/h1'), { s000: { ...stands.s000, g: '' } }));
    await assertFails(set(ref(db('lead'), 'stands/h1'), { s000: { ...stands.s000, g: 'x'.repeat(41) } }));
  });
  it('need a name, a known kind and coordinates', async () => {
    await assertFails(set(ref(db('lead'), 'stands/h1'), { s000: { ...stands.s000, n: '' } }));
    await assertFails(set(ref(db('lead'), 'stands/h1'), { s000: { ...stands.s000, n: 'x'.repeat(41) } }));
    await assertFails(set(ref(db('lead'), 'stands/h1'), { s000: { ...stands.s000, k: 'bunkier' } }));
    await assertFails(set(ref(db('lead'), 'stands/h1'), { s000: { ...stands.s000, lat: 91 } }));
    await assertFails(set(ref(db('lead'), 'stands/h1'), { s000: { n: '1', k: 'zwyzka', lat: 52 } }));
    await assertFails(set(ref(db('lead'), 'stands/h1'), { s000: { ...stands.s000, note: 'x' } }));
    await assertFails(set(ref(db('lead'), 'stands/h1'), { other: stands.s000 }));
  });
  it('are visible to confirmed participants only', async () => {
    await set(ref(db('lead'), 'stands/h1'), stands);
    await assertSucceeds(get(ref(db('a'), 'stands/h1')));
    await assertFails(get(ref(db('c'), 'stands/h1')));
    await assertFails(get(ref(db('stranger'), 'stands/h1')));
  });
  it('are deleted by the leader, also together with the hunt', async () => {
    await set(ref(db('lead'), 'stands/h1'), stands);
    await assertFails(set(ref(db('a'), 'stands/h1'), null));
    await assertSucceeds(set(ref(db('lead'), 'stands/h1'), null));
    await set(ref(db('lead'), 'stands/h1'), stands);
    await assertSucceeds(update(ref(db('lead')), { 'hunts/h1': null, 'participants/h1': null, 'stands/h1': null }));
  });
});

describe('club stands', () => {
  const stands = { s000: { n: '1', k: 'zwyzka', lat: 52.1, lng: 21.1 } };
  it('are read and written only by people who gave the passphrase', async () => {
    await assertFails(get(ref(db('x'), 'club/stands')));
    await assertFails(set(ref(db('x'), 'club/stands'), stands));
    await assertFails(set(ref(db('x'), 'club/members/x'), 'zle-haslo'));
    await assertFails(set(ref(db('x'), 'club/members/y'), PASS)); // not for someone else
    await assertSucceeds(set(ref(db('x'), 'club/members/x'), PASS));
    await assertFails(get(ref(db('x'), 'club/members/x')));
    // club/access/<uid> holds nothing; being allowed to read it tells the grading service of the
    // oral exam that this account gave the passphrase.
    await assertSucceeds(get(ref(db('x'), 'club/access/x')));
    await assertFails(get(ref(db('stranger'), 'club/access/stranger')));
    await assertFails(get(ref(db('stranger'), 'club/access/x')));
    await assertFails(get(ref(db('x'), 'club/access')));
    await assertFails(set(ref(db('x'), 'club/access/x'), true));
    await assertSucceeds(set(ref(db('x'), 'club/stands'), stands));
    await assertSucceeds(set(ref(db('x'), 'club/stands'), { s000: { ...stands.s000, g: 'Dolina' } }));
    await assertSucceeds(get(ref(db('x'), 'club/stands')));
    await assertFails(get(ref(db('stranger'), 'club/stands')));
    await assertFails(set(ref(db('x'), 'club/stands'), { s000: { ...stands.s000, k: 'bunkier' } }));
    await assertFails(set(ref(db('x'), 'club/other'), 1));
  });
  it('are unlocked by creating or joining a hunt', async () => {
    await update(ref(db('lead')), {
      'joins/h1/lead': PASS,
      'club/members/lead': PASS,
      'hunts/h1': huntData('lead'),
      'participants/h1/lead': { name: 'Jan Prowadzący', role: 'leader', status: 'confirmed', joinedAt: serverTimestamp() },
      'userHunts/lead/h1': true,
    });
    await assertSucceeds(get(ref(db('lead'), 'club/stands')));
    await assertSucceeds(update(ref(db('a')), { 'joins/h1/a': PASS, 'club/members/a': PASS, 'participants/h1/a': { name: 'Osoba a', role: 'hunter', status: 'registered', joinedAt: serverTimestamp() }, 'userHunts/a/h1': true }));
    await assertSucceeds(get(ref(db('a'), 'club/stands')));
  });
});

describe('sightings', () => {
  const sight = (uid: string, extra: Record<string, unknown> = {}) => ({
    uid,
    species: 'boar',
    count: '3-6',
    lat: 52.1,
    lng: 21.1,
    heading: 42,
    src: 'compass',
    ts: serverTimestamp(),
    ...extra,
  });
  beforeEach(async () => {
    await createHunt('lead');
    await join('a', 'beater');
    await join('b');
    await join('c');
    await update(ref(db('lead'), 'participants/h1/a'), { status: 'confirmed' });
    await update(ref(db('lead'), 'participants/h1/b'), { status: 'confirmed' });
  });
  it('can be reported by confirmed participants only while the hunt is live', async () => {
    await assertFails(set(ref(db('a'), 'sightings/h1/s1'), sight('a')));
    await update(ref(db('lead'), 'hunts/h1'), { status: 'live' });
    await assertSucceeds(set(ref(db('a'), 'sightings/h1/s1'), sight('a', { driveId: 'd1' })));
    await assertSucceeds(set(ref(db('b'), 'sightings/h1/s2'), sight('b'))); // hunters too
    await assertFails(set(ref(db('c'), 'sightings/h1/s3'), sight('c'))); // not confirmed
    await assertFails(set(ref(db('a'), 'sightings/h1/s4'), sight('b'))); // in someone else's name
  });
  it('are checked: species, count, heading, server time', async () => {
    await update(ref(db('lead'), 'hunts/h1'), { status: 'live' });
    await assertFails(set(ref(db('a'), 'sightings/h1/x'), sight('a', { species: 'bear' })));
    await assertFails(set(ref(db('a'), 'sightings/h1/x'), sight('a', { count: '10' })));
    await assertFails(set(ref(db('a'), 'sightings/h1/x'), sight('a', { heading: 360 })));
    await assertFails(set(ref(db('a'), 'sightings/h1/x'), sight('a', { ts: 5 })));
    await assertFails(set(ref(db('a'), 'sightings/h1/x'), sight('a', { note: 'x' })));
    await assertSucceeds(set(ref(db('a'), 'sightings/h1/x'), sight('a', { count: '6+', heading: 359.5, src: 'buttons' })));
  });
  it('cannot be changed, only deleted by the author or the leader', async () => {
    await update(ref(db('lead'), 'hunts/h1'), { status: 'live' });
    await set(ref(db('a'), 'sightings/h1/s1'), sight('a'));
    await set(ref(db('a'), 'sightings/h1/s2'), sight('a'));
    await assertFails(update(ref(db('a'), 'sightings/h1/s1'), { heading: 90 }));
    await assertFails(set(ref(db('b'), 'sightings/h1/s1'), null));
    await assertSucceeds(set(ref(db('a'), 'sightings/h1/s1'), null));
    await assertSucceeds(set(ref(db('lead'), 'sightings/h1/s2'), null));
  });
  it('are visible to confirmed participants only and purged by the leader', async () => {
    await update(ref(db('lead'), 'hunts/h1'), { status: 'live' });
    await set(ref(db('a'), 'sightings/h1/s1'), sight('a'));
    await assertSucceeds(get(ref(db('b'), 'sightings/h1')));
    await assertFails(get(ref(db('c'), 'sightings/h1')));
    await assertFails(set(ref(db('a'), 'sightings/h1'), null));
    await assertSucceeds(update(ref(db('lead')), { 'positions/h1': null, 'tracks/h1': null, 'sightings/h1': null }));
  });
});

describe('shots (pokot)', () => {
  const shot = (uid: string, extra: Record<string, unknown> = {}) => ({ uid, outcome: 'unknown', ts: serverTimestamp(), ...extra });
  const fire = (who: string, id: string, extra: Record<string, unknown> = {}) =>
    update(ref(db(who)), { [`shots/h1/${id}`]: shot(who, extra), [`shotSpots/h1/${id}`]: { lat: 52.1, lng: 21.1 } });
  const live = () => update(ref(db('lead'), 'hunts/h1'), { status: 'live' });
  const end = () => update(ref(db('lead'), 'hunts/h1'), { status: 'ended', endedAt: serverTimestamp() });
  beforeEach(async () => {
    await createHunt('lead');
    await join('a'); // hunter
    await join('b'); // hunter
    await join('c', 'beater');
    await join('d'); // hunter, not confirmed
    for (const u of ['a', 'b', 'c']) await update(ref(db('lead'), `participants/h1/${u}`), { status: 'confirmed' });
  });
  it('are logged by confirmed hunters and the leader, only while the hunt is live', async () => {
    await assertFails(fire('a', 's1'));
    await live();
    await assertSucceeds(fire('a', 's1', { driveId: 'd1' }));
    await assertSucceeds(fire('lead', 's2'));
    await assertFails(fire('c', 's3')); // beater
    await assertFails(fire('d', 's4')); // not confirmed
    await assertFails(update(ref(db('a')), { 'shots/h1/s5': shot('b') })); // in someone else's name
    await assertFails(update(ref(db('a')), { 'shotSpots/h1/s6': { lat: 1, lng: 1 } })); // a spot with no shot
  });
  it('are checked: outcome, game, note, server time', async () => {
    await live();
    await assertFails(fire('a', 'x', { outcome: 'hit' }));
    await assertFails(fire('a', 'x', { game: 'bear' }));
    await assertFails(fire('a', 'x', { note: 'x'.repeat(121) }));
    await assertFails(fire('a', 'x', { ts: 5 }));
    await assertFails(fire('a', 'x', { lat: 1 }));
    await assertSucceeds(fire('a', 'x', { outcome: 'kill', game: 'boar_sow', note: 'przy paśniku' }));
  });
  it('the shooter sets the outcome and can undo, but cannot move or reassign the shot', async () => {
    await live();
    await fire('a', 's1', { driveId: 'd1' });
    await fire('a', 's2');
    await assertSucceeds(update(ref(db('a'), 'shots/h1/s1'), { outcome: 'kill', game: 'fox' }));
    await assertFails(update(ref(db('a'), 'shots/h1/s1'), { driveId: 'd2' }));
    await assertFails(update(ref(db('a'), 'shots/h1/s1'), { uid: 'b' }));
    await assertFails(update(ref(db('a'), 'shots/h1/s1'), { ts: 1 }));
    await assertFails(update(ref(db('b'), 'shots/h1/s1'), { outcome: 'miss' }));
    await assertFails(update(ref(db('b')), { 'shots/h1/s2': null, 'shotSpots/h1/s2': null }));
    await assertSucceeds(update(ref(db('a')), { 'shots/h1/s2': null, 'shotSpots/h1/s2': null }));
    await end();
    await assertSucceeds(update(ref(db('a'), 'shots/h1/s1'), { outcome: 'wound' })); // still fixable after the hunt
    await assertFails(fire('a', 's3')); // but no new shots
  });
  it('the leader corrects anything, adds game and assigns it to hunters or to nobody', async () => {
    await live();
    await fire('a', 's1', { driveId: 'd1' });
    await end();
    await assertSucceeds(update(ref(db('lead'), 'shots/h1/s1'), { uid: 'b', driveId: 'd2', outcome: 'kill', game: 'fox' }));
    await assertSucceeds(set(ref(db('lead'), 'shots/h1/n1'), { uid: '-', outcome: 'kill', game: 'hare', ts: serverTimestamp() }));
    await assertSucceeds(set(ref(db('lead'), 'shots/h1/n2'), { uid: 'a', outcome: 'kill', game: 'fox', ts: serverTimestamp() }));
    await assertFails(set(ref(db('lead'), 'shots/h1/n3'), { uid: 'c', outcome: 'kill', ts: serverTimestamp() })); // a beater
    await assertFails(set(ref(db('lead'), 'shots/h1/n4'), { uid: 'zz', outcome: 'kill', ts: serverTimestamp() })); // not in the hunt
    await assertSucceeds(update(ref(db('lead')), { 'shots/h1/n2': null, 'shotSpots/h1/n2': null })); // as the app deletes
    await assertSucceeds(update(ref(db('b')), { 'shots/h1/s1': null, 'shotSpots/h1/s1': null })); // now b's shot
  });
  it('are frozen once the leader locks the pokot, until unlocked', async () => {
    await live();
    await fire('a', 's1');
    await assertFails(update(ref(db('lead'), 'hunts/h1'), { pokotLockedAt: serverTimestamp() })); // only after the end
    await end();
    await assertFails(update(ref(db('a'), 'hunts/h1'), { pokotLockedAt: serverTimestamp() }));
    await assertFails(update(ref(db('lead'), 'hunts/h1'), { pokotLockedAt: 5 }));
    await assertSucceeds(update(ref(db('lead'), 'hunts/h1'), { pokotLockedAt: serverTimestamp(), pokotTitles: true }));
    await assertFails(update(ref(db('a'), 'shots/h1/s1'), { outcome: 'miss' }));
    await assertFails(update(ref(db('lead'), 'shots/h1/s1'), { outcome: 'miss' }));
    await assertFails(set(ref(db('lead'), 'shots/h1/n1'), { uid: '-', outcome: 'kill', ts: serverTimestamp() }));
    await assertSucceeds(update(ref(db('lead'), 'hunts/h1'), { pokotLockedAt: null }));
    await assertSucceeds(update(ref(db('lead'), 'shots/h1/s1'), { outcome: 'miss' }));
  });
  it('are visible to confirmed participants; spots are purged by the leader, shots stay', async () => {
    await live();
    await fire('a', 's1');
    await assertSucceeds(get(ref(db('c'), 'shots/h1')));
    await assertSucceeds(get(ref(db('c'), 'shotSpots/h1')));
    await assertFails(get(ref(db('d'), 'shots/h1')));
    await assertFails(get(ref(db('d'), 'shotSpots/h1')));
    await end();
    await update(ref(db('lead'), 'hunts/h1'), { pokotLockedAt: serverTimestamp() });
    await assertFails(set(ref(db('a'), 'shotSpots/h1'), null));
    await assertSucceeds(update(ref(db('lead')), { 'positions/h1': null, 'tracks/h1': null, 'sightings/h1': null, 'shotSpots/h1': null }));
    await assertSucceeds(update(ref(db('lead')), { 'hunts/h1': null, 'participants/h1': null, 'shots/h1': null }));
  });
});

describe('invitations', () => {
  const TOK = 'Abc_def-1234567890XYZw';
  const DAY = 24 * 3600e3;
  const invite = (uid: string, tok = TOK, exp = Date.now() + DAY, id = 'h1') =>
    update(ref(db(uid)), { [`invites/${id}/${tok}`]: { exp, createdAt: serverTimestamp() } });
  const guestJoin = (uid: string, tok = TOK, role = 'hunter', status = 'registered', id = 'h1') =>
    update(ref(db(uid)), {
      [`inviteJoins/${id}/${uid}`]: tok,
      [`participants/${id}/${uid}`]: { name: `Gość ${uid}`, role, status, joinedAt: serverTimestamp() },
      [`userHunts/${uid}/${id}`]: true,
    });

  it('can be created together with the hunt', async () => {
    await assertSucceeds(
      update(ref(db('lead')), {
        'joins/h1/lead': PASS,
        'hunts/h1': huntData('lead'),
        'participants/h1/lead': { name: 'Jan Prowadzący', role: 'leader', status: 'confirmed', joinedAt: serverTimestamp() },
        [`invites/h1/${TOK}`]: { exp: Date.now() + DAY, createdAt: serverTimestamp() },
      }),
    );
  });
  it('are created and read by the leader only', async () => {
    await createHunt('lead');
    await join('a');
    await assertFails(invite('a'));
    await assertSucceeds(invite('lead'));
    await assertSucceeds(get(ref(db('lead'), 'invites/h1')));
    await assertFails(get(ref(db('a'), 'invites/h1')));
    await assertFails(get(ref(db('stranger'), `invites/h1/${TOK}`)));
  });
  it('need a sane token and an expiry in the future, at most 100 days ahead', async () => {
    await createHunt('lead');
    await assertFails(invite('lead', 'short'));
    await assertFails(invite('lead', TOK, Date.now() - 1000));
    await assertFails(invite('lead', TOK, Date.now() + 101 * DAY));
    await assertFails(update(ref(db('lead')), { [`invites/h1/${TOK}`]: { exp: Date.now() + DAY, createdAt: serverTimestamp(), extra: 1 } }));
  });
  it('let a guest sign up without the passphrase, unconfirmed', async () => {
    await createHunt('lead');
    await invite('lead');
    await assertFails(guestJoin('g', TOK, 'hunter', 'confirmed'));
    await assertFails(guestJoin('g', TOK, 'leader'));
    await assertSucceeds(guestJoin('g', TOK, 'beater'));
    await assertSucceeds(get(ref(db('g'), 'participants/h1')));
    await assertFails(get(ref(db('g'), 'club/stands')));
    await assertSucceeds(update(ref(db('lead'), 'participants/h1/g'), { status: 'confirmed' }));
  });
  it('reject a wrong, revoked or expired token', async () => {
    await createHunt('lead');
    await assertFails(guestJoin('g'));
    await invite('lead');
    await assertFails(guestJoin('g', 'Zzz_def-1234567890XYZw'));
    await assertFails(guestJoin('g', `${TOK}/exp`));
    await update(ref(db('lead')), { 'invites/h1': null });
    await assertFails(guestJoin('g'));
    await env.withSecurityRulesDisabled((ctx) =>
      set(ref(ctx.database() as unknown as Database, `invites/h1/${TOK}`), { exp: Date.now() - 1000, createdAt: 1 }),
    );
    await assertFails(guestJoin('g'));
  });
  it('do not work for another hunt or once registration is closed', async () => {
    await createHunt('lead');
    await createHunt('lead2', 'h2');
    await invite('lead');
    await assertFails(guestJoin('g', TOK, 'hunter', 'registered', 'h2'));
    await update(ref(db('lead'), 'hunts/h1'), { status: 'closed' });
    await assertFails(guestJoin('g'));
  });
  it('do not let a guest create hunts or become a club member', async () => {
    await createHunt('lead');
    await invite('lead');
    await assertFails(set(ref(db('g'), 'club/members/g'), TOK));
    await assertFails(update(ref(db('g')), { 'joins/h9/g': TOK, 'hunts/h9': huntData('g') }));
  });
  it('let a confirmed guest see, but not change, the club seats', async () => {
    const seat = { s000: { n: '9A', k: 'zwyzka', lat: 52.1, lng: 21.1 } };
    await createHunt('lead');
    await env.withSecurityRulesDisabled((ctx) => set(ref(ctx.database() as unknown as Database, 'club/stands'), seat));
    await invite('lead');
    await guestJoin('g');
    await assertFails(set(ref(db('g'), 'club/guests/g'), 'h1'));
    await assertFails(get(ref(db('g'), 'club/stands')));
    await update(ref(db('lead'), 'participants/h1/g'), { status: 'confirmed' });
    await assertFails(set(ref(db('g'), 'club/guests/x'), 'h1'));
    await assertSucceeds(set(ref(db('g'), 'club/guests/g'), 'h1'));
    await assertSucceeds(get(ref(db('g'), 'club/stands')));
    await assertFails(set(ref(db('g'), 'club/stands'), seat));
    await assertFails(get(ref(db('g'), 'club/guests/g')));
    // Removed from the hunt: the seats are hidden again.
    await update(ref(db('lead')), { 'participants/h1/g': null });
    await assertFails(get(ref(db('g'), 'club/stands')));
  });
  it('the token used cannot be read back, and goes when the guest withdraws', async () => {
    await createHunt('lead');
    await invite('lead');
    await guestJoin('g');
    await assertFails(get(ref(db('lead'), 'inviteJoins/h1/g')));
    await assertSucceeds(update(ref(db('g')), { 'participants/h1/g': null, 'inviteJoins/h1/g': null, 'userHunts/g/h1': null }));
  });
  it('are deleted with the hunt', async () => {
    await createHunt('lead');
    await invite('lead');
    await assertSucceeds(update(ref(db('lead')), { 'hunts/h1': null, 'participants/h1': null, 'invites/h1': null }));
  });
});

describe('crew planning', () => {
  const ROUTE = '52.1,21.1;52.11,21.1;52.12,21.11';
  const setup = async () => {
    await createHunt('lead');
    await join('h', 'hunter');
    await join('b', 'beater');
    await join('t', 'beater');
    await join('p', 'hunter'); // stays unconfirmed
    for (const u of ['h', 'b', 't']) await update(ref(db('lead'), `participants/h1/${u}`), { status: 'confirmed' });
    await env.withSecurityRulesDisabled((ctx) =>
      set(ref(ctx.database() as unknown as Database, 'drives/h1/d1'), { name: 'Miot 1', start: '08:00', end: '09:00', area: '52,21;52.1,21;52.1,21.1' }),
    );
  };
  const live = () => update(ref(db('lead'), 'hunts/h1'), { status: 'live' });

  it('meeting points are set by the leader as a single point', async () => {
    await setup();
    await assertFails(update(ref(db('h'), 'hunts/h1'), { meet: '52.1,21.1' }));
    await assertFails(update(ref(db('lead'), 'hunts/h1'), { meet: '52.1,21.1;52.2,21.2' }));
    await assertSucceeds(update(ref(db('lead'), 'hunts/h1'), { meet: '52.1,21.1' }));
    await assertSucceeds(update(ref(db('lead'), 'drives/h1/d1'), { meet: '52.12,21.11' }));
    await assertFails(update(ref(db('b'), 'drives/h1/d1'), { meet: '52.12,21.11' }));
  });
  it('routes are drawn by the leader and seen by confirmed participants', async () => {
    await setup();
    await assertFails(set(ref(db('b'), 'routes/h1/d1/b'), ROUTE));
    await assertFails(set(ref(db('lead'), 'routes/h1/d1/b'), '52.1,21.1'));
    await assertFails(set(ref(db('lead'), 'routes/h1/d1/b'), 'x'));
    await assertSucceeds(set(ref(db('lead'), 'routes/h1/d1'), { b: ROUTE, t: ROUTE }));
    await assertSucceeds(get(ref(db('b'), 'routes/h1')));
    await assertSucceeds(get(ref(db('h'), 'routes/h1')));
    await assertFails(get(ref(db('p'), 'routes/h1')));
    await assertFails(get(ref(db('stranger'), 'routes/h1')));
  });
  it('a hunter writes only their own stand, the leader anyone’s', async () => {
    await setup();
    await assertSucceeds(set(ref(db('h'), 'seats/h1/d1/h'), '9A'));
    await assertFails(set(ref(db('h'), 'seats/h1/d1/b'), '9A'));
    await assertFails(set(ref(db('b'), 'seats/h1/d1/b'), '3')); // beaters have no stands
    await assertFails(set(ref(db('p'), 'seats/h1/d1/p'), '3')); // not confirmed
    await assertFails(set(ref(db('h'), 'seats/h1/d9/h'), '3')); // no such drive
    await assertFails(set(ref(db('h'), 'seats/h1/d1/h'), 'x'.repeat(21)));
    await assertSucceeds(set(ref(db('lead'), 'seats/h1/d1/b'), '12'));
    await assertSucceeds(set(ref(db('h'), 'seats/h1/d1/h'), null));
    await assertSucceeds(get(ref(db('b'), 'seats/h1')));
    await assertFails(get(ref(db('p'), 'seats/h1')));
  });
  it('phones: own number, stored at sign-up, seen only by confirmed participants', async () => {
    await createHunt('lead');
    await assertSucceeds(
      update(ref(db('x')), {
        'joins/h1/x': PASS,
        'participants/h1/x': { name: 'Osoba x', role: 'hunter', status: 'registered', joinedAt: serverTimestamp() },
        'phones/h1/x': '+48600100200',
      }),
    );
    await assertFails(set(ref(db('y'), 'phones/h1/y'), '600100200')); // not a participant
    await assertFails(set(ref(db('x'), 'phones/h1/x'), '600 100 200'));
    await assertFails(set(ref(db('x'), 'phones/h1/x'), '123'));
    await assertFails(set(ref(db('lead'), 'phones/h1/x'), '600100201'));
    await assertFails(get(ref(db('x'), 'phones/h1'))); // not confirmed yet
    await assertSucceeds(get(ref(db('lead'), 'phones/h1')));
    await update(ref(db('lead'), 'participants/h1/x'), { status: 'confirmed' });
    await assertSucceeds(get(ref(db('x'), 'phones/h1')));
    await assertSucceeds(update(ref(db('lead')), { 'participants/h1/x': null, 'phones/h1/x': null }));
  });
  it('transport: a participant or an outside person with a phone, set by the leader', async () => {
    await setup();
    await assertFails(set(ref(db('t'), 'transport/h1'), { boar: { uid: 't' } }));
    await assertFails(set(ref(db('lead'), 'transport/h1'), { boar: { uid: 'nobody' } }));
    await assertFails(set(ref(db('lead'), 'transport/h1'), { bear: { uid: 't' } }));
    await assertFails(set(ref(db('lead'), 'transport/h1'), { deer: { name: 'Kierowca' } }));
    await assertFails(set(ref(db('lead'), 'transport/h1'), { deer: { uid: 't', name: 'X', phone: '600100200' } }));
    await assertSucceeds(set(ref(db('lead'), 'transport/h1'), { boar: { uid: 't' }, deer: { name: 'Kierowca', phone: '600100200' } }));
    await assertSucceeds(get(ref(db('h'), 'transport/h1')));
    await assertFails(get(ref(db('p'), 'transport/h1')));
  });
  it('messages: sent by the leader, acknowledged by each recipient', async () => {
    await setup();
    const msg = { text: 'Naganka rusza.', to: 'beater', ts: serverTimestamp() };
    await assertFails(set(ref(db('h'), 'messages/h1/m1'), msg));
    await assertFails(set(ref(db('lead'), 'messages/h1/m1'), { ...msg, to: 'dogs' }));
    await assertFails(set(ref(db('lead'), 'messages/h1/m1'), { ...msg, text: 'x'.repeat(201) }));
    await assertFails(set(ref(db('lead'), 'messages/h1/m1'), { ...msg, ts: 5 }));
    await assertSucceeds(set(ref(db('lead'), 'messages/h1/m1'), msg));
    await assertSucceeds(set(ref(db('lead'), 'messages/h1/m2'), { ...msg, to: 'u:b' }));
    await assertSucceeds(get(ref(db('b'), 'messages/h1')));
    await assertFails(get(ref(db('p'), 'messages/h1')));
    await assertFails(set(ref(db('b'), 'msgAcks/h1/m1/b'), 5));
    await assertSucceeds(set(ref(db('b'), 'msgAcks/h1/m1/b'), serverTimestamp()));
    await assertFails(set(ref(db('b'), 'msgAcks/h1/m1/t'), serverTimestamp()));
    await assertFails(set(ref(db('b'), 'msgAcks/h1/m9/b'), serverTimestamp())); // no such message
    await assertFails(set(ref(db('p'), 'msgAcks/h1/m1/p'), serverTimestamp()));
    await assertSucceeds(get(ref(db('lead'), 'msgAcks/h1')));
    await assertSucceeds(update(ref(db('lead')), { 'messages/h1/m1': null, 'msgAcks/h1/m1': null }));
  });
  it('carcasses: moved by the shooter or leader, taken by the carrier', async () => {
    await setup();
    await live();
    await set(ref(db('lead'), 'transport/h1'), { boar: { uid: 't' } });
    await set(ref(db('h'), 'shots/h1/s1'), { uid: 'h', outcome: 'kill', game: 'boar_sow', ts: serverTimestamp() });
    await assertFails(update(ref(db('h'), 'carcasses/h1/s9'), { lat: 52.1, lng: 21.1 })); // no such shot
    await assertFails(update(ref(db('b'), 'carcasses/h1/s1'), { lat: 52.1, lng: 21.1 })); // not involved
    await assertFails(update(ref(db('h'), 'carcasses/h1/s1'), { lat: 52.1 }));
    await assertSucceeds(update(ref(db('h'), 'carcasses/h1/s1'), { lat: 52.1, lng: 21.1 }));
    await assertSucceeds(update(ref(db('lead'), 'carcasses/h1/s1'), { lat: 52.2, lng: 21.2 }));
    await assertFails(update(ref(db('t'), 'carcasses/h1/s1'), { pickedBy: 'b', pickedAt: serverTimestamp() }));
    await assertFails(update(ref(db('t'), 'carcasses/h1/s1'), { pickedBy: 't', pickedAt: 5 }));
    await assertSucceeds(update(ref(db('t'), 'carcasses/h1/s1'), { pickedBy: 't', pickedAt: serverTimestamp() }));
    await assertSucceeds(get(ref(db('b'), 'carcasses/h1')));
    await assertFails(get(ref(db('p'), 'carcasses/h1')));
    await assertSucceeds(update(ref(db('t'), 'carcasses/h1/s1'), { pickedBy: null, pickedAt: null }));
  });
  it('route plans are drawn by the leader and seen only by leaders', async () => {
    await setup();
    const LINES = '52.1,21.1;52.1,21.12;52.12,21.1;52.12,21.12';
    const plan = { lines: LINES, gaps: 'middle', v: { 3: { 0: ROUTE, 2: ROUTE } } };
    await assertFails(set(ref(db('b'), 'routePlans/h1/d1'), plan));
    await assertSucceeds(set(ref(db('lead'), 'routePlans/h1/d1'), plan));
    await assertFails(set(ref(db('lead'), 'routePlans/h1/d1/lines'), ROUTE));
    await assertFails(set(ref(db('lead'), 'routePlans/h1/d1/gaps'), 'left'));
    await assertFails(set(ref(db('lead'), 'routePlans/h1/d1/v/21/0'), ROUTE));
    await assertFails(set(ref(db('lead'), 'routePlans/h1/d1/v/3/0'), 'x'));
    await assertSucceeds(set(ref(db('lead'), 'routePlans/h1/d1/n'), 7));
    await assertFails(set(ref(db('lead'), 'routePlans/h1/d1/n'), 21));
    await assertFails(set(ref(db('lead'), 'routePlans/h1/d1/n'), 2.5));
    await assertFails(set(ref(db('lead'), 'routePlans/h1/d1/n'), '7'));
    await assertFails(set(ref(db('lead'), 'routePlans/h1/d1/other'), 'x'));
    await assertFails(get(ref(db('b'), 'routePlans/h1')));
    await assertSucceeds(get(ref(db('lead'), 'routePlans/h1')));
  });
  it('route assignments are written by the leader together with the routes', async () => {
    await setup();
    await assertFails(set(ref(db('b'), 'routeAssign/h1/d1/b'), '3:0'));
    await assertFails(set(ref(db('lead'), 'routeAssign/h1/d1/b'), '3:x'));
    await assertSucceeds(update(ref(db('lead')), { 'routes/h1/d1': { b: ROUTE, t: ROUTE }, 'routeAssign/h1/d1': { b: '3:0', t: '3:2!' } }));
    await assertSucceeds(get(ref(db('b'), 'routeAssign/h1')));
    await assertFails(get(ref(db('p'), 'routeAssign/h1')));
  });
  it('beaters mark a dog and "I am here" on their own row; the leader can change the dog', async () => {
    await setup();
    await assertSucceeds(update(ref(db('b'), 'participants/h1/b'), { dog: true, here: serverTimestamp() }));
    await assertFails(update(ref(db('b'), 'participants/h1/b'), { here: 5 }));
    await assertFails(update(ref(db('b'), 'participants/h1/b'), { dog: 'yes' }));
    await assertFails(update(ref(db('h'), 'participants/h1/b'), { dog: false }));
    await assertSucceeds(update(ref(db('lead'), 'participants/h1/b'), { dog: false }));
    await assertSucceeds(update(ref(db('b'), 'participants/h1/b'), { here: null }));
    await assertSucceeds(
      update(ref(db('n')), {
        'joins/h1/n': PASS,
        'participants/h1/n': { name: 'Nowy', role: 'beater', status: 'registered', joinedAt: serverTimestamp(), dog: true },
        'userHunts/n/h1': true,
      }),
    );
  });
  it('are purged and deleted by the leader', async () => {
    await setup();
    await set(ref(db('lead'), 'messages/h1/m1'), { text: 'x', to: 'all', ts: serverTimestamp() });
    await set(ref(db('lead'), 'routes/h1/d1'), { b: ROUTE });
    await assertFails(update(ref(db('h')), { 'messages/h1': null }));
    await assertSucceeds(update(ref(db('lead')), { 'phones/h1': null, 'messages/h1': null, 'msgAcks/h1': null, 'carcasses/h1': null }));
    await assertSucceeds(update(ref(db('lead')), { 'drives/h1/d1': null, 'routes/h1/d1': null, 'seats/h1/d1': null, 'routePlans/h1/d1': null, 'routeAssign/h1/d1': null }));
    await assertSucceeds(update(ref(db('lead')), { 'hunts/h1': null, 'participants/h1': null, 'routes/h1': null, 'routePlans/h1': null, 'routeAssign/h1': null, 'seats/h1': null, 'transport/h1': null }));
  });
});

describe('leader devices and deputies', () => {
  const TOK = 'Pair_def-1234567890XYZw';
  const MIN = 60e3;
  const code = (uid: string, tok = TOK, exp = Date.now() + 10 * MIN) =>
    update(ref(db(uid)), { [`hunts/h1/leaders/${uid}`]: 'device', [`leaderPair/h1/${tok}`]: { exp, createdAt: serverTimestamp() } });
  const pair = (uid: string, tok = TOK, consume = true) =>
    update(ref(db(uid)), {
      [`leaderPairJoins/h1/${uid}`]: tok,
      [`hunts/h1/leaders/${uid}`]: 'device',
      ...(consume ? { [`leaderPair/h1/${tok}`]: null } : {}),
      [`userHunts/${uid}/h1`]: true,
    });
  /** This device becomes the leader in the field: the leader's row moves to it. */
  const takeOver = (uid: string, from: string) =>
    update(ref(db(uid)), {
      'hunts/h1/leaderUid': uid,
      [`participants/h1/${uid}`]: { name: 'Jan Prowadzący', role: 'leader', status: 'confirmed', joinedAt: serverTimestamp() },
      [`participants/h1/${from}`]: null,
    });
  const confirmed = async (u: string, role = 'hunter') => {
    await join(u, role);
    await update(ref(db('lead'), `participants/h1/${u}`), { status: 'confirmed' });
  };

  it('a pairing code is made and read by a leader device only, valid at most 15 minutes', async () => {
    await createHunt('lead');
    await confirmed('a');
    await assertFails(code('a'));
    await assertFails(code('lead', TOK, Date.now() + 16 * MIN));
    await assertFails(code('lead', 'short'));
    await assertSucceeds(code('lead'));
    await assertSucceeds(get(ref(db('lead'), 'leaderPair/h1')));
    await assertFails(get(ref(db('a'), 'leaderPair/h1')));
  });
  it('the code adds a phone as a leader device once', async () => {
    await createHunt('lead');
    await assertFails(pair('phone')); // no code yet
    await code('lead');
    await assertFails(pair('phone', 'Zzzz_def-1234567890XYZw'));
    await assertFails(pair('phone', TOK, false)); // must use the code up
    await assertSucceeds(pair('phone'));
    await assertFails(pair('phone2')); // already used
    await assertFails(get(ref(db('lead'), 'leaderPairJoins/h1/phone')));
  });
  it('an expired code does not work', async () => {
    await createHunt('lead');
    await env.withSecurityRulesDisabled((ctx) =>
      update(ref(ctx.database() as unknown as Database), { 'hunts/h1/leaders/lead': 'device', [`leaderPair/h1/${TOK}`]: { exp: Date.now() - 1000, createdAt: 1 } }),
    );
    await assertFails(pair('phone'));
  });
  it('a paired phone takes over the leader row; the computer keeps its rights', async () => {
    await createHunt('lead');
    await confirmed('a');
    await join('b');
    await assertFails(takeOver('phone', 'lead')); // not a leader device
    await code('lead');
    await pair('phone');
    await assertFails(takeOver('a', 'lead'));
    await assertSucceeds(takeOver('phone', 'lead'));
    await assertSucceeds(get(ref(db('phone'), 'participants/h1')));
    // both devices lead
    await assertSucceeds(update(ref(db('lead'), 'participants/h1/b'), { status: 'confirmed' }));
    await assertSucceeds(update(ref(db('phone'), 'hunts/h1'), { status: 'live' }));
    await assertSucceeds(set(ref(db('lead'), 'messages/h1/m1'), { text: 'Start', to: 'all', ts: serverTimestamp() }));
    await assertSucceeds(set(ref(db('phone'), 'shots/h1/s1'), { uid: 'phone', outcome: 'kill', game: 'boar_sow', ts: serverTimestamp() }));
    // the computer still sees everything without a participant row of its own
    for (const path of ['participants/h1', 'positions/h1', 'shots/h1', 'drives/h1', 'messages/h1', 'phones/h1'])
      await assertSucceeds(get(ref(db('lead'), path)));
    await assertFails(get(ref(db('stranger'), 'participants/h1')));
    // and the computer can take the field back
    await assertSucceeds(takeOver('lead', 'phone'));
  });
  it('nobody else can take leaderUid or make themselves a device', async () => {
    await createHunt('lead');
    await confirmed('a');
    await assertFails(update(ref(db('a'), 'hunts/h1'), { leaderUid: 'a' }));
    await assertFails(update(ref(db('a'), 'hunts/h1/leaders'), { a: 'device' }));
    await assertFails(update(ref(db('lead'), 'hunts/h1/leaders'), { a: 'device' }));
    await assertFails(update(ref(db('lead'), 'hunts/h1'), { leaderUid: 'a' }));
  });
  it('a confirmed participant can be made deputy and then leads, but cannot pair or appoint', async () => {
    await createHunt('lead');
    await confirmed('a');
    await join('b');
    await confirmed('c');
    await assertFails(update(ref(db('lead'), 'hunts/h1/leaders'), { b: 'deputy' })); // not confirmed
    await assertFails(update(ref(db('a'), 'hunts/h1/leaders'), { a: 'deputy' }));
    await assertSucceeds(update(ref(db('lead'), 'hunts/h1/leaders'), { a: 'deputy' }));
    await assertSucceeds(update(ref(db('a'), 'participants/h1/b'), { status: 'confirmed' }));
    await assertSucceeds(set(ref(db('a'), 'drives/h1/d1'), { name: 'Miot 1', start: '08:00', end: '09:00', area: '52,21;52.1,21;52.1,21.1' }));
    await assertFails(update(ref(db('a'), 'participants/h1/lead'), { role: 'hunter' }));
    await assertFails(update(ref(db('a'), 'hunts/h1/leaders'), { c: 'deputy' }));
    await assertFails(update(ref(db('a'), 'hunts/h1/leaders'), { a: 'device' }));
    await assertFails(update(ref(db('a'), 'hunts/h1'), { leaderUid: 'a' }));
    await assertFails(code('a'));
    // a device removes the deputy, or the deputy withdraws and steps down at once
    await assertSucceeds(update(ref(db('lead'), 'hunts/h1/leaders'), { a: null }));
    await assertFails(update(ref(db('a'), 'participants/h1/c'), { role: 'beater' }));
    await update(ref(db('lead'), 'hunts/h1/leaders'), { a: 'deputy' });
    await assertSucceeds(update(ref(db('a')), { 'participants/h1/a': null, 'hunts/h1/leaders/a': null, 'userHunts/a/h1': null }));
    await assertFails(update(ref(db('c')), { 'participants/h1/c': null, 'hunts/h1/leaders/c': null })); // not a deputy: may not touch the hunt
  });
  /** Hand the hunt to `to`: the new leader row, the old one becomes a hunter, the leader's devices drop out. */
  const handOver = (by: string, to: string, old = 'lead', extra: Record<string, unknown> = {}) =>
    update(ref(db(by)), {
      'hunts/h1/leaderUid': to,
      'hunts/h1/leaderName': `Osoba ${to}`,
      [`participants/h1/${to}/role`]: 'leader',
      [`participants/h1/${old}/role`]: 'hunter',
      ...extra,
    });
  it('a leader device hands the hunt to a confirmed participant', async () => {
    await createHunt('lead');
    await confirmed('a');
    await join('b');
    await confirmed('c', 'beater');
    // not to someone unconfirmed, not without making them the leader row, not keeping two leader rows
    await assertFails(handOver('lead', 'b'));
    await assertFails(update(ref(db('lead')), { 'hunts/h1/leaderUid': 'a' }));
    await assertFails(update(ref(db('lead')), { 'hunts/h1/leaderUid': 'a', 'participants/h1/a/role': 'leader' }));
    await assertFails(update(ref(db('lead')), { 'participants/h1/a/role': 'leader' }));
    // nobody but a leader device
    await assertFails(handOver('a', 'a'));
    await assertFails(handOver('c', 'a'));
    await update(ref(db('lead'), 'hunts/h1/leaders'), { c: 'deputy' });
    await assertFails(handOver('c', 'a'));
    await assertFails(handOver('c', 'c', 'lead', { 'hunts/h1/leaders/c': null }));
    // the old leader can stay on as a deputy, but cannot change their name on the way
    await assertFails(handOver('lead', 'a', 'lead', { 'participants/h1/lead/name': 'Inny' }));
    await assertSucceeds(handOver('lead', 'a', 'lead', { 'hunts/h1/leaders/lead': 'deputy' }));
    const h = (await get(ref(db('a'), 'hunts/h1'))).val();
    expect(h.leaderUid).toBe('a');
    expect(h.leaders).toEqual({ c: 'deputy', lead: 'deputy' });
    // the new leader leads; the old one is now a deputy and cannot take it back
    await assertSucceeds(update(ref(db('a'), 'participants/h1/b'), { status: 'confirmed' }));
    await assertSucceeds(update(ref(db('a'), 'hunts/h1'), { status: 'live' }));
    await assertFails(handOver('lead', 'lead', 'a'));
    await assertFails(update(ref(db('lead'), 'hunts/h1/leaders'), { b: 'deputy' }));
    await assertSucceeds(update(ref(db('a'), 'hunts/h1/leaders'), { lead: null }));
    await assertFails(update(ref(db('lead'), 'hunts/h1'), { status: 'ended' }));
    // and can hand it on again
    await assertSucceeds(handOver('a', 'b', 'a'));
  });
  it('a paired computer hands over too and its devices drop out', async () => {
    await createHunt('lead');
    await confirmed('a');
    await code('lead');
    await pair('phone');
    await takeOver('phone', 'lead');
    // the computer may not make itself a deputy (it has no participant row), only the leader in the field
    await assertFails(handOver('lead', 'a', 'phone', { 'hunts/h1/leaders/lead': 'deputy' }));
    await assertSucceeds(handOver('lead', 'a', 'phone', { 'hunts/h1/leaders/lead': null, 'hunts/h1/leaders/phone': null, 'leaderPair/h1': null, 'leaderPairJoins/h1': null }));
    await assertFails(get(ref(db('lead'), 'participants/h1')));
    await assertFails(update(ref(db('phone'), 'hunts/h1'), { status: 'live' }));
    expect((await get(ref(db('a'), 'participants/h1/phone/role'))).val()).toBe('hunter');
  });
  it('codes and used codes go with the hunt', async () => {
    await createHunt('lead');
    await code('lead');
    await pair('phone');
    await assertSucceeds(
      update(ref(db('phone')), { 'hunts/h1': null, 'participants/h1': null, 'leaderPair/h1': null, 'leaderPairJoins/h1': null }),
    );
  });
});

describe('accident alarm and first-aid kits', () => {
  const at = { lat: 52.1, lng: 21.2 };
  const alarm = (uid: string, extra: Record<string, unknown> = {}) => ({ uid, ...at, acc: 12, note: 'postrzał w udo', ts: serverTimestamp(), ...extra });
  const setup = async () => {
    await createHunt('lead');
    for (const u of ['a', 'h', 'd']) {
      await join(u);
      await update(ref(db('lead'), `participants/h1/${u}`), { status: 'confirmed' });
    }
    await join('p'); // stays unconfirmed
    await update(ref(db('lead'), 'hunts/h1/leaders'), { d: 'deputy' });
  };
  const tsOf = async (uid: string) => (await get(ref(db('lead'), `alarms/h1/${uid}/ts`))).val() as number;
  const approve = (by: string, uid: string, ts: number) =>
    update(ref(db(by)), {
      [`alarms/h1/${uid}/approvedBy`]: by,
      [`alarms/h1/${uid}/approvedAt`]: serverTimestamp(),
      [`alarms/h1/${uid}/rejectedBy`]: null,
      [`alarms/h1/${uid}/rejectedAt`]: null,
      [`alerts/h1/${uid}`]: { uid, ...at, acc: 12, note: 'postrzał w udo', ts, by, at: serverTimestamp() },
    });

  it('a confirmed participant raises an alarm that only leader devices and deputies read', async () => {
    await setup();
    await assertFails(set(ref(db('p'), 'alarms/h1/p'), alarm('p')));
    await assertFails(set(ref(db('a'), 'alarms/h1/h'), alarm('h')));
    await assertFails(set(ref(db('stranger'), 'alarms/h1/stranger'), alarm('stranger')));
    await assertSucceeds(set(ref(db('a'), 'alarms/h1/a'), alarm('a')));
    await assertSucceeds(get(ref(db('a'), 'alarms/h1/a')));
    await assertFails(get(ref(db('a'), 'alarms/h1')));
    await assertFails(get(ref(db('h'), 'alarms/h1/a')));
    await assertSucceeds(get(ref(db('lead'), 'alarms/h1')));
    await assertSucceeds(get(ref(db('d'), 'alarms/h1')));
  });

  it('are checked: position, note, server time, no extra fields', async () => {
    await setup();
    await assertFails(set(ref(db('a'), 'alarms/h1/a'), alarm('a', { ts: 5 })));
    await assertFails(set(ref(db('a'), 'alarms/h1/a'), alarm('a', { lat: 95 })));
    await assertFails(set(ref(db('a'), 'alarms/h1/a'), alarm('a', { note: 'x'.repeat(121) })));
    await assertFails(set(ref(db('a'), 'alarms/h1/a'), alarm('a', { extra: 1 })));
    await assertFails(set(ref(db('a'), 'alarms/h1/a'), alarm('a', { uid: 'h' })));
  });

  it('reaches everyone only when a leader device or deputy approves it', async () => {
    await setup();
    await set(ref(db('a'), 'alarms/h1/a'), alarm('a'));
    const ts = await tsOf('a');
    // the reporter, another participant: neither approves nor writes the alert
    await assertFails(update(ref(db('a'), 'alarms/h1/a'), { approvedBy: 'a', approvedAt: serverTimestamp() }));
    await assertFails(approve('a', 'a', ts));
    await assertFails(approve('h', 'a', ts));
    await assertFails(set(ref(db('a'), 'alerts/h1/a'), { uid: 'a', ...at, ts, by: 'a', at: serverTimestamp() }));
    // a deputy approves in their own name only
    await assertFails(update(ref(db('d'), 'alarms/h1/a'), { approvedBy: 'lead', approvedAt: serverTimestamp() }));
    await assertSucceeds(approve('d', 'a', ts));
    await assertSucceeds(get(ref(db('h'), 'alerts/h1')));
    await assertSucceeds(get(ref(db('a'), 'alerts/h1')));
    await assertFails(get(ref(db('p'), 'alerts/h1')));
    await assertFails(get(ref(db('stranger'), 'alerts/h1')));
  });

  it('a rejected alarm is either rejected or approved, never both', async () => {
    await setup();
    await set(ref(db('a'), 'alarms/h1/a'), alarm('a'));
    await assertFails(update(ref(db('h'), 'alarms/h1/a'), { rejectedBy: 'h', rejectedAt: serverTimestamp() }));
    await assertSucceeds(update(ref(db('lead'), 'alarms/h1/a'), { rejectedBy: 'lead', rejectedAt: serverTimestamp(), approvedBy: null, approvedAt: null }));
    await assertFails(update(ref(db('lead'), 'alarms/h1/a'), { approvedBy: 'lead', approvedAt: serverTimestamp() }));
    await assertSucceeds(approve('lead', 'a', await tsOf('a')));
  });

  it('the reporter cancels; a leader raises an approved alarm at once and ends it; none after the hunt', async () => {
    await setup();
    await set(ref(db('a'), 'alarms/h1/a'), alarm('a'));
    await assertSucceeds(set(ref(db('a'), 'alarms/h1/a'), null));
    await assertSucceeds(
      update(ref(db('lead')), {
        'alarms/h1/lead': alarm('lead', { approvedBy: 'lead', approvedAt: serverTimestamp() }),
        'alerts/h1/lead': { uid: 'lead', ...at, ts: serverTimestamp(), by: 'lead', at: serverTimestamp() },
      }),
    );
    await assertFails(update(ref(db('h')), { 'alerts/h1/lead/closedAt': serverTimestamp() }));
    await assertSucceeds(update(ref(db('d')), { 'alerts/h1/lead/closedAt': serverTimestamp(), 'alarms/h1/lead': null }));
    await update(ref(db('lead'), 'hunts/h1'), { status: 'ended' });
    await assertFails(set(ref(db('a'), 'alarms/h1/a'), alarm('a')));
  });

  it('kits: each person marks their own, confirmed participants see them', async () => {
    await setup();
    await assertSucceeds(set(ref(db('a'), 'kits/h1/a'), 'at'));
    await assertSucceeds(set(ref(db('h'), 'kits/h1/h'), 't'));
    await assertFails(set(ref(db('a'), 'kits/h1/a'), 'bandage'));
    await assertFails(set(ref(db('a'), 'kits/h1/h'), 'a'));
    await assertFails(set(ref(db('stranger'), 'kits/h1/stranger'), 'a'));
    await assertFails(set(ref(db('lead'), 'kits/h1/a'), 'a'));
    await assertSucceeds(get(ref(db('h'), 'kits/h1')));
    await assertSucceeds(get(ref(db('d'), 'kits/h1')));
    await assertFails(get(ref(db('p'), 'kits/h1')));
    await assertSucceeds(set(ref(db('a'), 'kits/h1/a'), null));
    await assertSucceeds(set(ref(db('lead'), 'kits/h1/h'), null));
  });

  it('are purged and deleted by the leader', async () => {
    await setup();
    await set(ref(db('a'), 'alarms/h1/a'), alarm('a'));
    await set(ref(db('a'), 'kits/h1/a'), 'a');
    await assertFails(update(ref(db('h')), { 'alarms/h1': null, 'kits/h1': null }));
    await assertSucceeds(update(ref(db('lead')), { 'alarms/h1': null, 'alerts/h1': null, 'kits/h1': null }));
  });
});
