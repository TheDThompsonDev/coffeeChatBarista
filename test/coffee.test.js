import assert from 'node:assert/strict';
import test from 'node:test';
import { Client, MessageFlags, REST, RESTJSONErrorCodes } from 'discord.js';

// Never connect to the operator's Discord or Supabase projects during tests.
Object.assign(process.env, {
  DISCORD_TOKEN: 'test',
  DISCORD_CLIENT_ID: '123',
  SUPABASE_URL: 'https://coffee.invalid',
  SUPABASE_SERVICE_KEY: 'test'
});

const { filterLeftUsers } = await import('../src/services/matching.js');
const { execute: join } = await import('../src/commands/join.js');
const { initializeReactionRoleTracking } = await import('../src/services/reactionRoles.js');

test('startup registers join and requests only standard gateway intents', async t => {
  const register = t.mock.method(REST.prototype, 'put', async () => {});
  const login = t.mock.method(Client.prototype, 'login', async () => {});
  await import('../src/index.js');
  const [command] = register.mock.calls[0].arguments[1].body;
  assert.equal(command.name, 'coffee');
  assert.ok(command.options.some(option => option.name === 'join'));
  const client = login.mock.calls[0].this;
  assert.deepEqual(client.options.intents.toArray().sort(), [
    'GuildMessageReactions', 'GuildVoiceStates', 'Guilds'
  ]);
  await client.destroy();
});

test('matching checks only signed-up IDs and skips confirmed departures', async () => {
  const signups = [{ user_id: '1' }, { user_id: '2' }];
  const requests = [];
  const guild = { members: { async fetch(options) {
    requests.push(options);
    if (options.user === '2') throw { code: RESTJSONErrorCodes.UnknownMember };
  } } };
  assert.deepEqual(await filterLeftUsers([], guild), []);
  assert.deepEqual(await filterLeftUsers(signups, guild), [signups[0]]);
  assert.deepEqual(requests, [{ user: '1', force: true }, { user: '2', force: true }]);
});

test('a Discord outage must not silently drop signups', async () => {
  const guild = { members: { async fetch() { throw new Error('offline'); } } };
  await assert.rejects(filterLeftUsers([{ user_id: '1' }], guild), /offline/);
});

const settings = {
  announcements_channel_id: '1', pairings_channel_id: '2',
  signup_day_of_week: 1, signup_start_hour: 10, signup_end_hour: 15,
  ping_role_id: 'role', reaction_role_message_id: 'panel'
};

test('partial coffee reactions sync the notification role only on the panel', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json(settings));
  const handlers = {};
  initializeReactionRoleTracking({ on: (event, fn) => { handlers[event] = fn; } });
  const changes = [];
  const user = { id: '123', bot: false };
  const roles = {
    cache: new Set(),
    add(id) { changes.push(['add', id]); this.cache.add(id); },
    remove(id) { changes.push(['remove', id]); this.cache.delete(id); }
  };
  const fetchMember = t.mock.fn(async () => ({ user, roles }));
  const guild = { members: { fetch: fetchMember } };
  const message = { guild, guildId: 'guild', id: 'other' };
  const reaction = { partial: true, emoji: { name: '☕' }, message };
  await handlers.messageReactionAdd(reaction, user);
  assert.equal(fetchMember.mock.callCount(), 0);
  message.id = 'panel';
  await handlers.messageReactionAdd(reaction, user);
  await handlers.messageReactionRemove(reaction, user);
  assert.deepEqual(changes, [['add', 'role'], ['remove', 'role']]);
  assert.deepEqual(fetchMember.mock.calls[0].arguments[0], { user: user.id, force: true });
});

function setupJoin(t, { hour = 16, duplicate = false, countFails = false } = {}) {
  // Monday in December, UTC is six hours ahead of Central.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 14, hour) });
  const calls = [];
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (url, { method, body }) => {
    const table = new URL(url).pathname.split('/').pop();
    calls.push(method + ' ' + table);
    if (table === 'guild_settings') return Response.json(settings);
    if (method === 'POST') {
      writes.push(JSON.parse(body));
      return Response.json(JSON.parse(body));
    }
    if (method === 'HEAD') {
      return new Response(null, {
        status: countFails ? 500 : 200, headers: { 'Content-Range': '0-0/1' }
      });
    }
    if (duplicate && table === 'current_week_signups') return Response.json({ user_id: '123' });
    return Response.json({ code: 'PGRST116' }, { status: 406 });
  });
  const interaction = {
    guildId: 'guild',
    user: { id: '123', username: 'tester' },
    options: { getString: () => 'EMEA' },
    async deferReply(options) { calls.push(options); },
    async editReply({ content }) { calls.push('edit'); return content; }
  };
  return { interaction, calls, writes };
}

test('join acknowledges privately before database work and saves the signup', async t => {
  const { interaction, calls, writes } = setupJoin(t);
  assert.match(await join(interaction), /signed up.*EMEA.*\n\n.*#1/);
  assert.deepEqual(calls[0], { flags: MessageFlags.Ephemeral });
  assert.equal(calls.at(-1), 'edit');
  assert.deepEqual(writes, [
    { guild_id: 'guild', user_id: '123', username: 'tester', timezone_region: 'EMEA' },
    { guild_id: 'guild', user_id: '123' }
  ]);
});

test('join still confirms a saved signup if the count fails', async t => {
  const { interaction } = setupJoin(t, { countFails: true });
  t.mock.method(console, 'warn', () => {});
  assert.match(await join(interaction), /You're signed up/);
});

test('join rejects duplicates without writing', async t => {
  const { interaction, writes } = setupJoin(t, { duplicate: true });
  assert.match(await join(interaction), /already signed up/);
  assert.deepEqual(writes, []);
});

test('join closes at the configured Central end hour', async t => {
  const { interaction, writes } = setupJoin(t, { hour: 21 });
  assert.match(await join(interaction), /closed.*Monday from 10:00 AM to 3:00 PM CT/);
  assert.deepEqual(writes, []);
});
