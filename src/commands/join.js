import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { TIMEZONE_REGIONS } from '../config.js';
import { isSignupWindowOpen, formatDate, getSignupWindowDescription } from '../utils/timezones.js';
import { 
  upsertProfile, 
  isPenalized, 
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

export async function execute(commandInteraction) {
  const guildId = commandInteraction.guildId;
  if (!guildId) {
    return await commandInteraction.reply({
      content: '❌ This command can only be used in a server.',
      flags: MessageFlags.Ephemeral
    });
  }

  await commandInteraction.deferReply({ flags: MessageFlags.Ephemeral });

  const selectedTimezoneRegion = commandInteraction.options.getString('timezone');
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

    const userIsCurrentlyPenalized = await isPenalized(guildId, userId);
    if (userIsCurrentlyPenalized) {
      const userProfile = await getProfile(guildId, userId);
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

    await upsertProfile(guildId, userId, username, selectedTimezoneRegion);
    await addSignup(guildId, userId);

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
    console.error('Error in /coffee join:', joinCommandError);
    const outdatedSchema =
      joinCommandError?.code === 'PGRST204' &&
      joinCommandError.message?.includes("'profiles'");

    return commandInteraction.editReply({
      content: outdatedSchema
        ? '❌ Database schema is out of date for this command. Please ask the bot operator to re-run \`database-migration.sql\`, then try again.'
        : '❌ An error occurred while signing you up. Please try again later.'
    });
  }
}
