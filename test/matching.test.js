import assert from 'node:assert/strict';
import test from 'node:test';

Object.assign(process.env, {
  DISCORD_TOKEN: 'test', DISCORD_CLIENT_ID: '123',
  SUPABASE_URL: 'https://coffee.invalid', SUPABASE_SERVICE_KEY: 'test'
});

const { createMatches, runMatching } = await import('../src/services/matching.js');
const { currentWeek } = await import('../src/utils/timezones.js');

function pool(regions) {
  const names = { A: 'AMERICAS', E: 'EMEA', P: 'APAC' };
  return [...regions].map((region, i) => ({ user_id: String(i), timezone_region: names[region] }));
}

function met(user_a, user_b, weeksAgo = 1) {
  const last_week = new Date(Date.parse(currentWeek()) - weeksAgo * 7 * 86400_000).toISOString().slice(0, 10);
  return { user_a: String(user_a), user_b: String(user_b), last_week };
}

function groups(matches) {
  return matches.map(m => [m.user_a, m.user_b, m.user_c].filter(Boolean).sort().join('')).sort();
}

test('new partners in the same region win when all regions can be paired', () => {
  const signups = pool('AEPAEP');
  assert.deepEqual(groups(createMatches(signups, [])), ['03', '14', '25']);
});

test('a new cross-region match outranks a local repeat, even after 12 weeks', () => {
  const signups = pool('AAEE');
  const history = [met(1, 0, 28), met(2, 3), met(0, 3)];
  assert.deepEqual(groups(createMatches(signups, history)), ['02', '13']);
});

test('an early choice cannot strand a repeat when there is a fresh solution', () => {
  // 0 could take 1, but doing so leaves 2 and 3 with a repeat.
  const history = [met(2, 3), met(0, 3), met(1, 2)];
  assert.deepEqual(groups(createMatches(pool('AAAA'), history)), ['02', '13']);
});

test('a trio may contain a repeat if all three will meet at least one new person', () => {
  // Only 01, 02 and 34 are fresh. 1 and 2 can both meet 0 in a trio.
  const history = [met(1, 2), met(0, 3), met(0, 4), met(1, 3), met(1, 4), met(2, 3), met(2, 4)];
  assert.deepEqual(groups(createMatches(pool('AAEPP'), history)), ['012', '34']);
});

test('trio selection avoids a previously assigned pair if everyone can meet new people', () => {
  const results = groups(createMatches(pool('AAAAA'), [met(0, 1)]));
  assert.ok(results.every(group => !group.includes('01')));
});

test('an exhausted pool favors the oldest assignments and still includes everyone', () => {
  const history = [met(0, 1), met(2, 3), met(0, 2, 3), met(1, 3, 3), met(0, 3, 9), met(1, 2, 9)];
  assert.deepEqual(groups(createMatches(pool('AAEE'), history)), ['03', '12']);
  assert.deepEqual(groups(createMatches(pool('AA'), history)), ['01']);
  assert.deepEqual(createMatches(pool('A'), []), []);
  assert.deepEqual(createMatches([], []), []);
});

test('every participant has exactly one group, including at large events', () => {
  for (const n of [3, 8, 23, 36, 37, 101]) {
    const signups = pool('A'.repeat(n));
    const matches = createMatches(signups, [met(0, 1)]);
    const ids = matches.flatMap(m => [m.user_a, m.user_b, m.user_c].filter(Boolean));
    assert.deepEqual(ids.sort(), signups.map(s => s.user_id).sort());
    assert.equal(matches.filter(m => m.user_c).length, n % 2);
    assert.equal(matches[0].assigned_vc, 'coffee-chat-01');
    if (matches.length > 10) assert.equal(matches[10].needsCoordination, true);
  }
});

test('larger odd groups reserve someone with a fresh partner for the trio', () => {
  const signups = pool('A'.repeat(37));
  const history = [];
  // Only 0 can introduce both 1 and 2. Everyone else can meet any other person above 2.
  for (let a = 0; a < 3; a++) {
    for (let b = a + 1; b < 37; b++) {
      if (a !== 0 || b > 2) history.push(met(a, b));
    }
  }
  assert.ok(groups(createMatches(signups, history)).includes('012'));
});

test('history is isolated by server and includes later pages of assignments', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(new URL(url));
    return Response.json(requests.length === 1
      ? Array.from({ length: 1000 }, (_, i) => met('other', i))
      : [met(0, 1), met(0, 3)]);
  });
  assert.deepEqual(groups(await runMatching('guild', pool('AAEE'))), ['02', '13']);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].searchParams.get('offset'), '1000');
  for (const url of requests) {
    assert.equal(url.pathname, '/rest/v1/coffee_match_history');
    assert.equal(url.searchParams.get('guild_id'), 'eq.guild');
  }
});
