import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { queuePanelRefresh, regionPicker } from '../services/signupPanel.js';
import { recordFailure } from '../services/health.js';
import { TIMEZONE_REGIONS } from '../config.js';
import { isSignupWindowOpen, formatDate, getSignupWindowDescription } from '../utils/timezones.js';
import { 
  upsertProfile, 
  getProfile, 
  addSignup, 
  isSignedUp,
  getSignupCount
} from '../services/database.js';
import { getGuildSettings } from '../services/guildSettings.js';

export const data = new SlashCommandBuilder()
  .setName('coffee')
  .setDescription('Coffee chat commands')
  .setDMPermission(false)
  .addSubcommand(subcommand =>
    subcommand
      .setName('join')
      .setDescription('Sign up for this week\'s coffee chat')
      .addStringOption(option =>
        option
          .setName('timezone')
          .setDescription('Your timezone region')
          .setRequired(true)
          .addChoices(
            { name: 'Americas (North & South America)', value: TIMEZONE_REGIONS.AMERICAS },
            { name: 'EMEA (Europe, Middle East, Africa)', value: TIMEZONE_REGIONS.EMEA },
            { name: 'APAC (Asia Pacific)', value: TIMEZONE_REGIONS.APAC }
          )
      )
  );

export async function execute(commandInteraction, selectedTimezoneRegion = commandInteraction.options.getString('timezone')) {
  const guildId = commandInteraction.guildId;
  if (!guildId) {
    return await commandInteraction.reply({
      content: '❌ This command can only be used in a server.',
      flags: MessageFlags.Ephemeral
    });
  }

  // Only replace a private picker. A public button or slash command needs its own private reply.
  if (commandInteraction.message?.flags?.has(MessageFlags.Ephemeral)) {
    await commandInteraction.deferUpdate();
  } else {
    await commandInteraction.deferReply({ flags: MessageFlags.Ephemeral });
  }
  const finish = content => commandInteraction.editReply({ content, components: [] });
  const userId = commandInteraction.user.id;
  const username = commandInteraction.user.username;

  try {
    const guildSettings = await getGuildSettings(guildId);
    const guildIsConfigured = Boolean(
      guildSettings?.announcements_channel_id &&
      guildSettings?.pairings_channel_id
    );
    if (!guildIsConfigured) {
      return finish('❌ Coffee Chat Barista hasn\'t been set up yet. Ask an admin to run `/coffee setup`.');
    }

    if (!isSignupWindowOpen(guildSettings)) {
      return finish(`❌ Signups are currently closed. They open every ${getSignupWindowDescription(guildSettings)}.`);
    }

    const userProfile = await getProfile(guildId, userId);
    if (userProfile?.penalty_expires_at && new Date(userProfile.penalty_expires_at) > new Date()) {
      const penaltyExpiryDate = new Date(userProfile.penalty_expires_at);

      return finish(`❌ You are currently penalized for a no-show and cannot sign up.\n\nPenalty expires on **${formatDate(penaltyExpiryDate)}**.`);
    }

    const userAlreadySignedUp = await isSignedUp(guildId, userId);
    if (userAlreadySignedUp) {
      return finish(`You’re already signed up for this week (${userProfile?.timezone_region ?? 'see My status'}). To change regions, withdraw and join again before signups close.`);
    }

    if (!Object.values(TIMEZONE_REGIONS).includes(selectedTimezoneRegion)) {
      return commandInteraction.editReply(regionPicker());
    }
    if (!isSignupWindowOpen(guildSettings)) {
      return finish('Signups just closed. Please try again next week.');
    }
    await upsertProfile(guildId, userId, username, selectedTimezoneRegion);
    await addSignup(guildId, userId);
    queuePanelRefresh(commandInteraction.client, guildId);

    const currentSignupCount = await getSignupCount(guildId).catch(error => {
      console.warn('Signup saved but count unavailable:', error);
      return null;
    });
    const countMessage = currentSignupCount === null
      ? ''
      : `\n\nYou're signup **#${currentSignupCount}** this week.`;

    return finish(`☕ You're signed up for this week's coffee chat! (${selectedTimezoneRegion} region)${countMessage}`);
  } catch (joinCommandError) {
    if (joinCommandError?.code === '23505') {
      return finish("You're already signed up for this week.");
    }
    recordFailure(commandInteraction.client, 'Repeated failures signing people up.', joinCommandError);
    return finish('❌ Could not confirm your signup. Check \`/coffee status\` and try again if needed.');
  }
}
