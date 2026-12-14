import cron from 'node-cron';
import { postPairings, postNotEnoughSignups, sendPairingDMs, sendReminderDMs } from '../services/announcements.js';
import { postSignupAnnouncement, refreshSignupPanel } from '../services/signupPanel.js';
import { alertOwner, recordFailure } from '../services/health.js';
import {
  getSignupsWithProfiles, cleanupPreviousWeeks, savePairings, markPairingsPublished,
  getAllPairings, getIncompletePairings
} from '../services/database.js';
import { runMatching, filterPenalized, filterLeftUsers } from '../services/matching.js';
import { getAllConfiguredGuilds, heartbeat, markScheduledJobRun, withJobClaim } from '../services/guildSettings.js';
import { getCentralTimeNow, currentWeek, getResolvedSignupWindow } from '../utils/timezones.js';

const MINIMUM_SIGNUPS_FOR_MATCHING = 2;

// Compare positions within the Central Monday–Sunday week. Never re-open
// a closed window or send a reminder for a previous week's pairing.
export function dueJobs(settings) {
  const now = getCentralTimeNow();
  const week = currentWeek();
  const { dayOfWeek, startHour, endHour } = getResolvedSignupWindow(settings);
  const hour = ((now.getDay() + 6) % 7) * 24 + now.getHours();
  const day = ((dayOfWeek + 6) % 7) * 24;
  const matched = settings.last_matching_week === week;
  return {
    cleanup: settings.last_cleanup_week !== week,
    announce: hour >= day + startHour && hour < day + endHour &&
      settings.last_signup_announcement_week !== week && !matched,
    match: hour >= day + endHour && !matched,
    remind: hour >= day + 48 + 10 && matched && settings.last_reminder_week !== week
  };
}

export function initializeJobs(client) {
  let running = false;
  async function poll() {
    if (running || !client.isReady()) return;
    running = true;
    try {
      const guilds = await getAllConfiguredGuilds();
      for (const settings of guilds) {
        if (!settings.pairings_channel_id || !client.isReady()) continue;
        try {
          await pollGuild(client, settings);
        } catch (error) {
          recordFailure(client, 'Repeated weekly scheduling failures.', error);
        }
      }
    } catch (error) {
      recordFailure(client, 'Repeated database connectivity failures.', error);
    } finally {
      running = false;
    }
  }

  cron.schedule('* * * * *', poll, { timezone: 'America/Chicago' });
  client.on('shardResume', poll);
  void poll();
}

export async function pollGuild(client, settings) {
  if (!client.isReady()) return;
  const guildId = settings.guild_id;
  const previous = Date.parse(settings.last_healthy_at);
  if (!previous || Date.now() - previous >= 5 * 60_000) {
    await heartbeat(guildId);
    if (previous && Date.now() - previous > 12 * 60_000) {
      void alertOwner(client, 'The weekly scheduler is back after a gap of more than 12 minutes. Checking for missed work.');
    }
  }

  // A deleted signup message must never prevent matching.
  try {
    await refreshSignupPanel(client, settings);
  } catch (error) {
    recordFailure(client, 'Repeated errors updating the weekly signup count.', error);
  }

  if (!Object.values(dueJobs(settings)).some(Boolean)) return;
  await withJobClaim(guildId, async fresh => {
    if (!client.isReady()) return;
    const due = dueJobs(fresh);
    const week = currentWeek();
    if (due.cleanup) {
      await cleanupPreviousWeeks(guildId, week);
      await markScheduledJobRun(guildId, 'cleanup', week);
    }
    if (due.announce) await postSignupAnnouncement(client, guildId);
    if (due.match) {
      const existing = await getAllPairings(guildId);
      const pending = existing.filter(pair => pair.publication_pending);
      if (pending.length) {
        await publishMatches(client, guildId, pending, week);
      } else if (!existing.length && (fresh.last_signup_announcement_week === week ||
        (await getSignupsWithProfiles(guildId)).length > 0)) {
        await runMatchingForGuild(client, guildId);
      }
      await markScheduledJobRun(guildId, 'matching', week);
    }
    if (due.remind) {
      const incomplete = await getIncompletePairings(guildId);
      if (incomplete.length) await sendReminderDMs(client, guildId, incomplete);
      await markScheduledJobRun(guildId, 'reminder', week);
    }
  });
}

async function publishMatches(client, guildId, pairs, week) {
  if (!client.isReady() || week !== currentWeek()) throw new Error('Cannot publish matches now');
  await postPairings(client, guildId, pairs);
  await sendPairingDMs(client, guildId, pairs);
  await markPairingsPublished(guildId, week);
}

export async function runMatchingForGuild(discordClient, guildId) {
  const week = currentWeek();
  console.log(`Starting matching process for guild ${guildId}...`);
  
  let eligibleSignups = await getSignupsWithProfiles(guildId);
  console.log(`[${guildId}] Initial signups: ${eligibleSignups.length}`);
  
  eligibleSignups = filterPenalized(eligibleSignups);
  console.log(`[${guildId}] After filtering penalized: ${eligibleSignups.length}`);
  
  const discordGuild = await discordClient.guilds.fetch(guildId);
  eligibleSignups = await filterLeftUsers(eligibleSignups, discordGuild);
  console.log(`[${guildId}] After filtering left users: ${eligibleSignups.length}`);
  
  if (eligibleSignups.length < MINIMUM_SIGNUPS_FOR_MATCHING) {
    console.log(`[${guildId}] Not enough signups for matching`);
    await postNotEnoughSignups(discordClient, guildId);
    return;
  }
  
  const createdPairings = await runMatching(guildId, eligibleSignups, discordClient);
  console.log(`[${guildId}] Created ${createdPairings.length} pairings`);

  await discordGuild.channels.fetch();
  attachVoiceChannelIds(createdPairings, discordGuild);
  
  if (week !== currentWeek()) throw new Error('Week changed during matching');
  const saved = await savePairings(guildId, createdPairings);
  await publishMatches(discordClient, guildId, saved, week);
}

function attachVoiceChannelIds(pairings, discordGuild) {
  const voiceChannelIdByName = new Map();
  const duplicateVoiceChannelNames = new Set();

  for (const channel of discordGuild.channels.cache.values()) {
    if (!channel?.isVoiceBased?.()) continue;
    if (voiceChannelIdByName.has(channel.name)) {
      duplicateVoiceChannelNames.add(channel.name);
      voiceChannelIdByName.set(channel.name, null);
      continue;
    }
    voiceChannelIdByName.set(channel.name, channel.id);
  }

  for (const pairing of pairings) {
    const assignedChannelName = pairing.assigned_vc;
    const assignedChannelId = voiceChannelIdByName.get(assignedChannelName) || null;
    pairing.assigned_vc_channel_id = assignedChannelId;

    if (duplicateVoiceChannelNames.has(assignedChannelName)) {
      console.warn(
        `[${discordGuild.id}] Duplicate VC name "${assignedChannelName}" detected. Auto-complete disabled for this pairing.`
      );
      continue;
    }

    if (!assignedChannelId) {
      console.warn(
        `[${discordGuild.id}] Could not resolve VC "${assignedChannelName}". Users can still complete manually with /coffee complete.`
      );
    }
  }
}
