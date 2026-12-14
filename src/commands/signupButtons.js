import { MessageFlags } from 'discord.js';
import { currentWeek } from '../utils/timezones.js';
import { TIMEZONE_REGIONS } from '../config.js';
import { execute as join } from './join.js';
import { execute as leave } from './leave.js';
import { execute as status } from './status.js';
import { execute as help } from './help.js';

export async function handleSignupButton(interaction) {
  const [prefix, week, action] = interaction.customId.split(':');
  if (prefix !== 'coffee') return;
  if (!interaction.guildId || week !== currentWeek()) {
    return interaction.reply({
      flags: MessageFlags.Ephemeral,
      content: 'This signup post has expired. Use the latest post or /coffee status.'
    });
  }
  if (action === 'status') return status(interaction);
  if (action === 'help') return help(interaction);
  if (action === 'leave') return leave(interaction);
  // Older posts used "saved" for Join. They must ask for a region too.
  if (action === 'join' || action === 'saved') return join(interaction, null);
  if (Object.values(TIMEZONE_REGIONS).includes(action)) {
    return join(interaction, action);
  }
}
