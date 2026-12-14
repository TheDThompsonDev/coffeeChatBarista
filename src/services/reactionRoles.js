import { getGuildSettings } from './guildSettings.js';

const COFFEE_ROLE_EMOJI = '☕';

function isCoffeeRoleEmoji(emojiName) {
  return typeof emojiName === 'string' && emojiName.startsWith(COFFEE_ROLE_EMOJI);
}

async function syncMemberRoleFromReaction(messageReaction, reactingUser, shouldHaveRole) {
  if (!reactingUser || reactingUser.bot) {
    return;
  }

  // Even partial reaction events include the panel ID, guild ID and emoji.
  const { message, emoji } = messageReaction;
  if (!message?.guildId || !isCoffeeRoleEmoji(emoji?.name)) {
    return;
  }

  const guildId = message.guildId;
  const guildSettings = await getGuildSettings(guildId);

  if (!guildSettings?.ping_role_id || !guildSettings?.reaction_role_message_id) {
    return;
  }

  if (message.id !== guildSettings.reaction_role_message_id) {
    return;
  }

  const discordGuild =
    message.guild ?? await message.client.guilds.fetch(guildId);

  const guildMember = await discordGuild.members.fetch({ user: reactingUser.id, force: true });
  if (guildMember.user.bot) return;

  const roleId = guildSettings.ping_role_id;
  const memberHasRole = guildMember.roles.cache.has(roleId);

  if (shouldHaveRole && !memberHasRole) {
    await guildMember.roles.add(roleId, 'Coffee chat role opt-in reaction');
    console.log(`[${guildId}] Added role ${roleId} to user ${reactingUser.id} via ☕ reaction`);
    return;
  }

  if (!shouldHaveRole && memberHasRole) {
    await guildMember.roles.remove(roleId, 'Coffee chat role opt-out reaction');
    console.log(`[${guildId}] Removed role ${roleId} from user ${reactingUser.id} via ☕ reaction removal`);
  }
}

export function initializeReactionRoleTracking(discordClient) {
  discordClient.on('messageReactionAdd', async (messageReaction, reactingUser) => {
    try {
      await syncMemberRoleFromReaction(messageReaction, reactingUser, true);
    } catch (reactionAddError) {
      console.error('Error assigning role from reaction:', reactionAddError);
    }
  });

  discordClient.on('messageReactionRemove', async (messageReaction, reactingUser) => {
    try {
      await syncMemberRoleFromReaction(messageReaction, reactingUser, false);
    } catch (reactionRemoveError) {
      console.error('Error removing role from reaction:', reactionRemoveError);
    }
  });

  console.log('Reaction role tracking initialized');
}
