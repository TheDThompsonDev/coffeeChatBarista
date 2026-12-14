import { createClient } from '@supabase/supabase-js';
import { supabase as supabaseConfig } from '../config.js';

const supabaseClient = createClient(supabaseConfig.url, supabaseConfig.serviceKey);
const SCHEDULE_JOB_COLUMN_BY_TYPE = {
  cleanup: 'last_cleanup_week',
  matching: 'last_matching_week',
  reminder: 'last_reminder_week'
};

export async function getGuildSettings(guildId) {
  const { data, error } = await supabaseClient
    .from('guild_settings')
    .select('*')
    .eq('guild_id', guildId)
    .single();
  
  if (error && error.code !== 'PGRST116') {
    throw error;
  }
  
  return data;
}

export async function upsertGuildSettings(guildId, settings) {
  const { data, error } = await supabaseClient
    .from('guild_settings')
    .upsert({
      guild_id: guildId,
      ...settings
    }, {
      onConflict: 'guild_id'
    })
    .select()
    .single();
  
  if (error) throw error;
  return data;
}

export async function getAllConfiguredGuilds() {
  const { data, error } = await supabaseClient
    .from('guild_settings')
    .select('*')
    .not('announcements_channel_id', 'is', null);
  
  if (error) throw error;
  return data || [];
}

export async function deleteGuildSettings(guildId) {
  const { error } = await supabaseClient
    .from('guild_settings')
    .delete()
    .eq('guild_id', guildId);
  
  if (error) throw error;
}

export async function isGuildConfigured(guildId) {
  const settings = await getGuildSettings(guildId);
  return settings && settings.announcements_channel_id && settings.pairings_channel_id;
}

export async function markScheduledJobRun(guildId, jobType, weekOfDateString) {
  const targetColumnName = SCHEDULE_JOB_COLUMN_BY_TYPE[jobType];
  if (!targetColumnName) {
    throw new Error(`Unknown scheduled job type: ${jobType}`);
  }

  const { error } = await supabaseClient
    .from('guild_settings')
    .update({
      [targetColumnName]: weekOfDateString
    })
    .eq('guild_id', guildId);

  if (error) throw error;
}



export async function heartbeat(guildId) {
  const { error } = await supabaseClient.from('guild_settings')
    .update({ last_healthy_at: new Date().toISOString() }).eq('guild_id', guildId);
  if (error) throw error;
}

// A conditional update serializes overlapping Railway instances. A crashed
// worker's claim expires so another poll can resume the unfinished week.
export async function withJobClaim(guildId, run) {
  const now = new Date();
  const until = new Date(now.getTime() + 10 * 60_000).toISOString();
  const { data, error } = await supabaseClient.from('guild_settings')
    .update({ job_claim_until: until }).eq('guild_id', guildId)
    .or(`job_claim_until.is.null,job_claim_until.lt.${now.toISOString()}`)
    .select('*').maybeSingle();
  if (error) throw error;
  if (!data) return false;
  try {
    await run(data);
    return true;
  } finally {
    const result = await supabaseClient.from('guild_settings')
      .update({ job_claim_until: null }).eq('guild_id', guildId).eq('job_claim_until', until);
    if (result.error) throw result.error;
  }
}
