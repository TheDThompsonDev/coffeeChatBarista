import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { queuePanelRefresh } from '../services/signupPanel.js';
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

export async function execute(commandInteraction, region = null) {
  const guildId = commandInteraction.guildId;
  if (!guildId) {
    return await commandInteraction.reply({
      content: '❌ This command can only be used in a server.',
      flags: MessageFlags.Ephemeral
    });
  }

  await commandInteraction.deferReply({ flags: MessageFlags.Ephemeral });

  let selectedTimezoneRegion = region ?? commandInteraction.options.getString('timezone');
  const userId = commandInteraction.user.id;
  const username = commandInteraction.user.username;

  try {
    const guildSettings = await getGuildSettings(guildId);
    const guildIsConfigured = Boolean(
      guildSettings?.announcements_channel_id &&
      guildSettings?.pairings_channel_id
    );
    if (!guildIsConfigured) {
      return commandInteraction.editReply({
        content: '❌ Coffee Chat Barista hasn\'t been set up yet. Ask an admin to run `/coffee setup`.'
      });
    }

    if (!isSignupWindowOpen(guildSettings)) {
      return commandInteraction.editReply({
        content: `❌ Signups are currently closed. They open every ${getSignupWindowDescription(guildSettings)}.`
      });
    }

    const userProfile = await getProfile(guildId, userId);
    if (userProfile?.penalty_expires_at && new Date(userProfile.penalty_expires_at) > new Date()) {
      const penaltyExpiryDate = new Date(userProfile.penalty_expires_at);

      return commandInteraction.editReply({
        content: `❌ You are currently penalized for a no-show and cannot sign up.\n\nPenalty expires on **${formatDate(penaltyExpiryDate)}**.`
      });
    }

    const userAlreadySignedUp = await isSignedUp(guildId, userId);
    if (userAlreadySignedUp) {
      return commandInteraction.editReply({
        content: '❌ You\'re already signed up for this week\'s coffee chat!'
      });
    }

    if (selectedTimezoneRegion === 'saved') selectedTimezoneRegion = userProfile?.timezone_region;
    if (!Object.values(TIMEZONE_REGIONS).includes(selectedTimezoneRegion)) {
      return commandInteraction.editReply({
        content: 'Choose Americas, EMEA or APAC on the signup post first. We’ll remember your choice for next time.'
      });
    }
    if (!isSignupWindowOpen(guildSettings)) {
      return commandInteraction.editReply({ content: 'Signups just closed. Please try again next week.' });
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

    return commandInteraction.editReply({
      content: `☕ You're signed up for this week's coffee chat! (${selectedTimezoneRegion} timezone)${countMessage}`
    });
  } catch (joinCommandError) {
    if (joinCommandError?.code === '23505') {
      return commandInteraction.editReply({ content: "You're already signed up for this week." });
    }
    recordFailure(commandInteraction.client, 'Repeated failures signing people up.', joinCommandError);
    return commandInteraction.editReply({
      content: '❌ Could not confirm your signup. Check \`/coffee status\` and try again if needed.'
    });
  }
}
