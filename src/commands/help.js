import { MessageFlags, SlashCommandBuilder, EmbedBuilder } from 'discord.js';
import { getSignupTiming, getSignupWindowDescription } from '../utils/timezones.js';
import { getGuildSettings } from '../services/guildSettings.js';

const COFFEE_BROWN_COLOR = '#6F4E37';

export const data = new SlashCommandBuilder()
  .setName('coffee')
  .setDescription('Coffee chat commands')
  .addSubcommand(subcommand =>
    subcommand
      .setName('help')
      .setDescription('Learn how Coffee Chat Barista works')
  );

export async function execute(commandInteraction) {
  await commandInteraction.deferReply({ flags: MessageFlags.Ephemeral });
  const guildSettings = commandInteraction.guildId
    ? await getGuildSettings(commandInteraction.guildId).catch(() => null)
    : null;
  const signupWindow = getSignupWindowDescription(guildSettings);
  const { extension } = getSignupTiming(guildSettings);
  
  const helpEmbed = new EmbedBuilder()
    .setColor(COFFEE_BROWN_COLOR)
    .setTitle('☕ Coffee Chat Barista - How It Works')
    .setDescription(
      'Coffee Chat Barista pairs community members for weekly 1-on-1 coffee chats to build connections.\n\n' +
      (extension ? `**This week only** · Signup deadline and matching on ${extension}.\n\n` : '') +
      '**Regular weekly cycle**\n' +
      `1. Signups open every **${signupWindow}**\n` +
      'Select **Join this week** and choose your region privately to finish signing up. Pick a region every week. The ☕ role is for notifications only.\n' +
      '2. Matches are created after signups close\n' +
      '3. Check your DMs or use **My status** for your partner and voice channel\n' +
      '4. Meet your partner anytime during the week\n' +
      '5. Your chat is auto-logged when you use your assigned VC together, or you can run `/coffee complete`\n' +
      '6. If your partner doesn\'t show, use `/coffee report @user` (moderators review reports before penalties)\n\n' +
      '**Commands:**\n' +
      '`/coffee join <timezone>` — Sign up for this week\n' +
      '`/coffee leave` — Withdraw before signups close\n' +
      '`/coffee status` — Check your match and status\n' +
      '`/coffee complete` — Manually log your chat as done\n' +
      '`/coffee leaderboard` — See top participants\n' +
      '`/coffee report @user` — Report a no-show for moderator review\n' +
      '`/coffee help` — This message\n\n' +
      '**Timezone Options:**\n' +
      '• **AMERICAS** — North & South America\n' +
      '• **EMEA** — Europe, Middle East, Africa\n' +
      '• **APAC** — Asia Pacific\n\n' +
      'We try to introduce you to at least one new person each week. We prefer someone new in your region, then someone new in another region. If everyone has met, we favor older matches.\n\n' +
      '*No-shows may result in a temporary ban from signups.*'
    )
    .setFooter({ text: 'Let\'s build connections, one coffee chat at a time! ☕' })
    .setTimestamp();
  
  await commandInteraction.editReply({
    embeds: [helpEmbed]
  });
}
