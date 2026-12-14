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

const { currentWeek, isSignupWindowOpen } = await import('../src/utils/timezones.js');
const { dueJobs, pollGuild } = await import('../src/scheduler/jobs.js');
const { signupPanel, refreshSignupPanel, postSignupAnnouncement } = await import('../src/services/signupPanel.js');
const { handleSignupButton } = await import('../src/commands/signupButtons.js');
const { alertOwner, initializeHealth } = await import('../src/services/health.js');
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

function setupJoin(t, { hour = 16, duplicate = false, countFails = false, profile = null, schedule = settings } = {}) {
  // Monday in December, UTC is six hours ahead of Central.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 14, hour) });
  const calls = [];
  const writes = [];
  let signedUp = duplicate;
  t.mock.method(globalThis, 'fetch', async (url, { method, body }) => {
    const table = new URL(url).pathname.split('/').pop();
    calls.push(method + ' ' + table);
    if (table === 'guild_settings') return Response.json(schedule);
    if (table === 'profiles' && method === 'GET' && profile) return Response.json(profile);
    if (method === 'POST') {
      if (table === 'current_week_signups') signedUp = true;
      writes.push(JSON.parse(body));
      return Response.json(JSON.parse(body));
    }
    if (method === 'HEAD') {
      return new Response(null, {
        status: countFails ? 500 : 200, headers: { 'Content-Range': '0-0/1' }
      });
    }
    if (table === 'current_week_signups' && signedUp) return Response.json({ user_id: '123' });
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

const week = '2026-12-14';
const active = {
  ...settings, guild_id: 'guild', signup_message_channel_id: '1', signup_message_id: 'post',
  last_signup_announcement_week: week, last_cleanup_week: week
};

const extended = { ...active, signup_extended_to: '2026-12-15' };

test('one-time extension keeps the same signup post open overnight and delays matching', t => {
  const clock = t.mock.timers;
  clock.enable({ apis: ['Date'], now: Date.parse('2026-12-14T15:59:59Z') });
  assert.equal(isSignupWindowOpen(extended), false);
  for (const instant of ['2026-12-14T16:00:00Z', '2026-12-14T21:00:00Z', '2026-12-15T06:00:00Z', '2026-12-15T20:59:59Z']) {
    clock.setTime(Date.parse(instant));
    assert.equal(isSignupWindowOpen(extended), true);
    assert.equal(dueJobs(extended).announce, false);
    assert.equal(dueJobs(extended).match, false);
    const post = signupPanel(extended, 1);
    assert.match(post.embeds[0].data.description, /matching begins .*Tuesday, December 15 at 3:00 PM CT/);
    assert.equal(post.components[0].components[0].data.disabled, false);
  }
  clock.tick(1000);
  assert.equal(isSignupWindowOpen(extended), false);
  assert.equal(dueJobs(extended).match, true);
  assert.equal(dueJobs({ ...extended, last_matching_week: week }).match, false);
  assert.equal(signupPanel(extended, 1).components[0].components[0].data.disabled, true);
});

test('Tuesday signups and withdrawals work during the extension', async t => {
  const { interaction, writes } = setupJoin(t, { schedule: extended, hour: 40 });
  assert.match(await join(interaction), /signed up/);
  assert.equal(writes.length, 2);
  interaction.customId = 'coffee:' + week + ':leave';
  await handleSignupButton(interaction);
  assert.ok(globalThis.fetch.mock.calls.some(call => call.arguments[1].method === 'DELETE'));
});

test('extension applies only to that server and week, then Monday 10–3 resumes', t => {
  const clock = t.mock.timers;
  clock.enable({ apis: ['Date'], now: Date.parse('2026-12-14T21:00:00Z') });
  assert.equal(dueJobs(active).match, true);
  assert.equal(dueJobs(extended).match, false);
  clock.setTime(Date.parse('2026-12-21T15:59:59Z'));
  assert.equal(isSignupWindowOpen(extended), false);
  clock.tick(1000);
  assert.equal(dueJobs(extended).announce, true);
  assert.equal(isSignupWindowOpen(extended), true);
  assert.doesNotMatch(signupPanel(extended, 0).embeds[0].data.description, /Extended|December 15/);
  clock.setTime(Date.parse('2026-12-21T21:00:00Z'));
  assert.equal(isSignupWindowOpen(extended), false);
  assert.equal(dueJobs(extended).match, true);
  clock.setTime(Date.parse('2026-12-22T17:00:00Z'));
  assert.equal(isSignupWindowOpen(extended), false);
});

test('Central week changes at Monday midnight, including daylight saving time', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-14T05:59:59Z') });
  assert.equal(currentWeek(), '2026-12-07');
  t.mock.timers.tick(1000);
  assert.equal(currentWeek(), week);
  t.mock.timers.setTime(Date.parse('2027-03-15T04:59:59Z'));
  assert.equal(currentWeek(), '2027-03-08');
  t.mock.timers.tick(1000);
  assert.equal(currentWeek(), '2027-03-15');
});

test('the public post offers Join but no region shortcuts, then only status and help after close', t => {
  setupJoin(t);
  const render = () => JSON.parse(JSON.stringify(signupPanel(active, 12)));
  const panel = render();
  assert.match(panel.embeds[0].description, /12 people/);
  const buttons = panel.components.flatMap(row => row.components);
  assert.deepEqual(buttons.map(b => b.label), ['Join this week', 'My status', 'How it works', 'Withdraw']);
  assert.equal(buttons[0].custom_id, 'coffee:' + week + ':join');
  assert.ok(buttons.every(button => button.custom_id.startsWith('coffee:' + week) && !button.disabled));
  t.mock.timers.tick(5 * 3600_000);
  assert.deepEqual(render().components.flatMap(row => row.components).filter(b => !b.disabled)
    .map(b => b.label), ['My status', 'How it works']);
});

for (const action of ['join', 'saved']) {
  test(action + ' prompts returning members privately and only saves the region selected this week', async t => {
    const { interaction, calls, writes } = setupJoin(t, { profile: { timezone_region: 'APAC' } });
    delete interaction.options;
    interaction.customId = 'coffee:' + week + ':' + action;
    interaction.editReply = async payload => JSON.parse(JSON.stringify(payload));
    const picker = await handleSignupButton(interaction);
    assert.deepEqual(calls[0], { flags: MessageFlags.Ephemeral });
    assert.match(picker.content, /Choose one to finish/);
    assert.deepEqual(writes, []);
    const choices = picker.components[0].components;
    assert.deepEqual(choices.map(button => button.label), ['Americas', 'EMEA', 'APAC']);
    interaction.customId = choices[1].custom_id;
    interaction.message = { flags: new Set([MessageFlags.Ephemeral]) };
    interaction.deferUpdate = t.mock.fn();
    const confirmation = await handleSignupButton(interaction);
    assert.equal(interaction.deferUpdate.mock.callCount(), 1);
    assert.deepEqual(confirmation.components, []);
    assert.match(confirmation.content, /signed up.*EMEA/);
    assert.equal(writes[0].timezone_region, 'EMEA');
    assert.deepEqual(writes[1], { guild_id: 'guild', user_id: '123' });
  });
}

test('first-time members must pick a region and stale posts never enroll them', async t => {
  const { interaction, writes } = setupJoin(t);
  interaction.customId = 'coffee:' + week + ':join';
  assert.match(await handleSignupButton(interaction), /Which region/);
  interaction.customId = 'coffee:2026-12-07:AMERICAS';
  interaction.reply = async options => options.content;
  assert.match(await handleSignupButton(interaction), /expired/);
  assert.deepEqual(writes, []);
  interaction.customId = 'coffee:' + week + ':AMERICAS';
  assert.match(await handleSignupButton(interaction), /signed up.*AMERICAS/);
  assert.equal(writes.length, 2);
});

test('choosing a region after close cannot finish an earlier signup prompt', async t => {
  const { interaction, writes } = setupJoin(t);
  interaction.customId = 'coffee:' + week + ':join';
  assert.match(await handleSignupButton(interaction), /Which region/);
  t.mock.timers.tick(5 * 3600_000);
  interaction.customId = 'coffee:' + week + ':APAC';
  assert.match(await handleSignupButton(interaction), /closed/);
  assert.deepEqual(writes, []);
});

test('an existing signup keeps its region if Join is clicked again', async t => {
  const { interaction, writes } = setupJoin(t, { duplicate: true, profile: { timezone_region: 'AMERICAS' } });
  interaction.customId = 'coffee:' + week + ':join';
  assert.match(await handleSignupButton(interaction), /already signed up.*AMERICAS/);
  assert.deepEqual(writes, []);
});

test('penalties apply to button clicks too', async t => {
  const { interaction, writes } = setupJoin(t, { profile: { penalty_expires_at: '2026-12-21' } });
  interaction.customId = 'coffee:' + week + ':EMEA';
  assert.match(await handleSignupButton(interaction), /penalized/);
  assert.deepEqual(writes, []);
});

test('withdrawal and membership checks only touch the current guild and week', async t => {
  const { interaction } = setupJoin(t, { duplicate: true });
  const fetchMock = globalThis.fetch;
  interaction.customId = 'coffee:' + week + ':leave';
  await handleSignupButton(interaction);
  const requests = fetchMock.mock.calls.slice(1).map(c => c.arguments);
  assert.deepEqual(requests.map(([, opts]) => opts.method), ['GET', 'DELETE']);
  for (const [url] of requests) {
    const params = new URL(url).searchParams;
    assert.equal(params.get('week_of'), 'eq.' + week);
    assert.equal(params.get('guild_id'), 'eq.guild');
    assert.equal(params.get('user_id'), 'eq.123');
  }
});

test('refresh updates the existing post without pinging the role or sending a second post', async t => {
  setupJoin(t);
  const edit = t.mock.fn();
  const client = { channels: { fetch: async () => ({ guildId: 'guild', messages: { edit } }) } };
  await refreshSignupPanel(client, active, true);
  await refreshSignupPanel(client, active, true);
  assert.equal(edit.mock.callCount(), 1);
  const [id, payload] = edit.mock.calls[0].arguments;
  assert.equal(id, 'post');
  assert.deepEqual(payload.allowedMentions, { parse: [] });
  assert.match(payload.embeds[0].data.description, /1 person/);
});

test('disconnected bot or unavailable signup database prevents announcement', async t => {
  setupJoin(t, { countFails: true });
  const send = t.mock.fn();
  const client = { isReady: () => false, channels: { fetch: async () => ({ guildId: 'guild', send }) } };
  await assert.rejects(postSignupAnnouncement(client, 'guild'));
  await pollGuild(client, active);
  assert.equal(send.mock.callCount(), 0);
});

test('missed jobs recover only within this week and respect persisted markers', t => {
  setupJoin(t, { hour: 19 });
  assert.equal(dueJobs(settings).announce, true);
  assert.deepEqual(dueJobs(active), { announce: false, cleanup: false, match: false, remind: false });
  t.mock.timers.tick(24 * 3600_000);
  assert.equal(dueJobs(active).match, true);
  assert.equal(dueJobs(settings).announce, false);
  const matched = { ...active, last_matching_week: week };
  assert.equal(dueJobs(matched).match, false);
  t.mock.timers.tick(24 * 3600_000);
  assert.equal(dueJobs(matched).remind, true);
  assert.equal(dueJobs({ ...matched, last_reminder_week: week }).remind, false);
  t.mock.timers.tick(5 * 24 * 3600_000);
  assert.equal(dueJobs(matched).remind, false);
  assert.equal(dueJobs(matched).announce, true);
});

test('owner alerts are private, rate limited and tolerate short reconnects', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const handlers = {};
  const send = t.mock.fn();
  const client = {
    application: { owner: { id: 'owner' } }, users: { send },
    isReady: () => false, on: (name, handler) => { handlers[name] = handler; }
  };
  initializeHealth(client);
  handlers.shardDisconnect();
  handlers.shardResume();
  t.mock.timers.tick(61000);
  assert.equal(send.mock.callCount(), 0);
  handlers.shardDisconnect();
  t.mock.timers.tick(61000);
  assert.equal(send.mock.callCount(), 1);
  assert.equal(send.mock.calls[0].arguments[0], 'owner');
  await alertOwner(client, 'Database unavailable');
  await alertOwner(client, 'Database unavailable');
  assert.equal(send.mock.callCount(), 2);
});

test('a restart after saving pairings resumes delivery without creating new matches', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T16:00:00Z') });
  const settings = { ...active, signup_message_id: null, last_healthy_at: new Date().toISOString() };
  const patches = [];
  t.mock.method(globalThis, 'fetch', async (url, { method, body }) => {
    const table = new URL(url).pathname.split('/').pop();
    if (method === 'PATCH') {
      const patch = JSON.parse(body);
      patches.push(patch);
      return patch.job_claim_until ? Response.json(settings) : new Response(null, { status: 204 });
    }
    if (method !== 'GET') throw new Error('Unexpected mutation');
    if (table === 'guild_settings') return Response.json(settings);
    if (table === 'current_week_pairings') {
      return Response.json([{ id: 9, user_a: '1', user_b: '2', assigned_vc: 'room', publication_pending: true }]);
    }
    throw new Error('Unexpected read');
  });
  const send = t.mock.fn();
  const dm = t.mock.fn();
  const client = {
    isReady: () => true,
    channels: { fetch: async () => ({ send }) },
    guilds: { fetch: async () => ({ members: { fetch: async () => ({ send: dm }) } }) }
  };
  await pollGuild(client, settings);
  assert.equal(send.mock.callCount(), 2);
  assert.equal(dm.mock.callCount(), 2);
  assert.deepEqual(patches.slice(1), [
    { publication_pending: false }, { last_matching_week: week }, { job_claim_until: null }
  ]);
});

test('a disconnected client never announces even if the database is healthy', async t => {
  setupJoin(t);
  const send = t.mock.fn();
  const client = { isReady: () => false, channels: { fetch: async () => ({ guildId: 'guild', send }) } };
  await assert.rejects(postSignupAnnouncement(client, 'guild'), /disconnected/);
  assert.equal(send.mock.callCount(), 0);
});
