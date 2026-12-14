import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { getSignupCount } from './database.js';
import { getGuildSettings, upsertGuildSettings } from './guildSettings.js';
import { currentWeek, formatHour, getResolvedSignupWindow, getSignupTiming, isSignupWindowOpen } from '../utils/timezones.js';
import { recordFailure } from './health.js';

const lastEdit = new Map();
const refreshTimers = new Map();

export function regionPicker() {
  const week = currentWeek();
  const choice = (region, label) => new ButtonBuilder()
    .setCustomId(`coffee:${week}:${region}`).setLabel(label).setStyle(ButtonStyle.Primary);
  return {
    content: '**Which region works best for you this week?**\n' +
      'Choose one to finish signing up. We’ll look for someone new in your region first. You may meet someone in another region to avoid a repeat.\n\n' +
      '**Americas** · North and South America\n**EMEA** · Europe, Middle East and Africa\n**APAC** · Asia Pacific',
    components: [new ActionRowBuilder().addComponents(
      choice('AMERICAS', 'Americas'), choice('EMEA', 'EMEA'), choice('APAC', 'APAC')
    )]
  };
}

export function signupPanel(settings, count) {
  const week = currentWeek();
  const { open, extension } = getSignupTiming(settings);
  const button = (action, label, style, needsOpen = true) => new ButtonBuilder()
    .setCustomId(`coffee:${week}:${action}`).setLabel(label).setStyle(style)
    .setDisabled(needsOpen && !open);
  const { endHour } = getResolvedSignupWindow(settings);
  const deadline = extension
    ? `**Extended this week!** Signups close and matching begins **${extension}**.`
    : `Signups close today at **${formatHour(endHour)} CT**.`;
  const instructions = open
    ? `${deadline} You can withdraw until then.\n\nSelect **Join this week**, then choose your region to finish signing up. We’ll look for someone new in your region first, then in another region before repeating a match.`
    : 'Signups have closed. Use **My status** to check your match, even if your DMs are off.';
  const embed = new EmbedBuilder()
    .setColor(open ? '#6F4E37' : '#59636B')
    .setTitle(open ? '☕ Coffee Chat Signups Open!' : '☕ Coffee Chat Signups Closed')
    .setDescription(`**${count} ${count === 1 ? 'person' : 'people'} signed up this week**\n\n${instructions}\n\nMatches appear in <#${settings.pairings_channel_id}>. You can also use \`/coffee status\`.`)
    .setFooter({ text: 'Week of ' + week + '  •  Sign up each week. The ☕ role is for notifications only.' });
  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(
        button('join', 'Join this week', ButtonStyle.Success),
        button('status', 'My status', ButtonStyle.Secondary, false),
        button('help', 'How it works', ButtonStyle.Secondary, false),
        button('leave', 'Withdraw', ButtonStyle.Danger)
      )
    ]
  };
}

export async function postSignupAnnouncement(client, guildId, options = {}) {
  const settings = await getGuildSettings(guildId);
  if (!settings?.announcements_channel_id || !settings.pairings_channel_id || !isSignupWindowOpen(settings)) {
    throw new Error('No open signup window');
  }
  const week = currentWeek();
  if (settings.last_signup_announcement_week === week && settings.signup_message_id) {
    try {
      return await refreshSignupPanel(client, settings, true);
    } catch (error) {
      // An admin can explicitly replace a deleted post.
      if (error.code !== 10008 || !options.announcementsChannel) throw error;
    }
  }
  const channel = options.announcementsChannel ?? await client.channels.fetch(settings.announcements_channel_id);
  const count = await getSignupCount(guildId);
  if (!client.isReady() || channel?.guildId !== guildId || !isSignupWindowOpen(settings)) {
    throw new Error('Cannot publish signups while disconnected or outside the configured server and window');
  }
  const message = await channel.send({
    content: settings.ping_role_id ? `<@&${settings.ping_role_id}>` : undefined,
    allowedMentions: { parse: [], roles: settings.ping_role_id ? [settings.ping_role_id] : [] },
    nonce: guildId + week.slice(5).replace('-', ''), enforceNonce: true,
    ...signupPanel(settings, count)
  });
  await upsertGuildSettings(guildId, {
    signup_message_id: message.id, signup_message_channel_id: channel.id,
    last_signup_announcement_week: week
  });
}

export async function refreshSignupPanel(client, settings, force = false) {
  if (!settings?.signup_message_id || settings.last_signup_announcement_week !== currentWeek()) return;
  const { guild_id: guildId, signup_message_id: id } = settings;
  const open = isSignupWindowOpen(settings);
  const prev = lastEdit.get(guildId);
  if (!force && prev?.id === id && prev.open === open && (!open || Date.now() - prev.at < 60_000)) return;
  const count = await getSignupCount(guildId);
  const panel = signupPanel(settings, count);
  const key = JSON.stringify(panel);
  if (prev?.key !== key || prev?.id !== id) {
    const channel = await client.channels.fetch(settings.signup_message_channel_id);
    if (channel?.guildId !== guildId) throw new Error('Signup channel does not belong to this server');
    await channel.messages.edit(id, { ...panel, allowedMentions: { parse: [] } });
  }
  lastEdit.set(guildId, { id, key, open, at: Date.now() });
}

// Coalesce bursts of button clicks. The minute poll repairs missed edits after restarts.
export function queuePanelRefresh(client, guildId) {
  if (!client || refreshTimers.has(guildId)) return;
  const timer = setTimeout(async () => {
    refreshTimers.delete(guildId);
    try {
      await refreshSignupPanel(client, await getGuildSettings(guildId), true);
    } catch (error) {
      recordFailure(client, 'Repeated errors updating the weekly signup count.', error);
    }
  }, 1500);
  timer.unref();
  refreshTimers.set(guildId, timer);
}
