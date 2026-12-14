# Coffee Chat Barista ☕

A Discord bot for facilitating weekly random 1-on-1 coffee chats in developer communities. Works across multiple Discord servers!

## Features

- **Multi-Server Support** - One bot instance serves unlimited Discord servers
- **Easy Setup** - Server admins run `/coffee setup` to configure (no env vars needed per-server)
- Weekly opt-in system with timezone preferences (AMERICAS, EMEA, APAC)
- Matching aims to introduce every participant to at least one new person each week
- Automatic trio creation for odd number of signups
- **Completion Tracking** - Auto-detects coffee chats via voice channels + manual `/coffee complete`
- **DM Notifications** - Participants are DM'd their match and reminded if they haven't met
- **Reaction Roles** - Members can opt into Coffee-Chatters role by reacting with ☕
- No-show reporting with admin review before penalties are applied
- Admin commands for moderation (list signups, trigger matching, manage penalties)
- Leaderboard to track top participants by completed chats
- Automated weekly cycle with cron jobs

## How matching works

The bot considers the entire eligible signup list together. It maximizes the number of people meeting someone new, including each member of a trio. It then minimizes repeated connections and favors new matches in the same region. A new cross-region partner takes priority over a repeat. When repeats are unavoidable, older pairings are preferred. Ties are randomized.

The bot looks at all known assignments in this server, including all three relationships in each trio. It stores only the latest week for each pair in `coffee_match_history`. Before this feature, only completed chats and retained current matches are available. Completed chats alone earn leaderboard credit. A member who has already met everyone available may have to repeat. An individual signup cannot form a chat alone.

## Quick Start (Server Owners)

1. **Add the bot to your server** using the install link
2. **Run `/coffee setup`** and select:
   - Announcements channel
   - Pairings channel  
   - Moderator role
   - Role to ping for signups
3. **Join this week** opens a private region picker. Members must choose Americas, EMEA or APAC each week to complete signup. They can also use `/coffee join` with a region. The ☕ reaction only subscribes members to alerts.
4. **My status** shows the match privately even if DMs are disabled. **Withdraw** works until signups close. The count refreshes after changes and the bot disables signup buttons at closing time.

## Commands

| Command | Description |
|---------|-------------|
| `/coffee setup` | Configure the bot for your server (Admin only) |
| `/coffee join <timezone>` | Sign up for this week's coffee chat |
| `/coffee leave` | Withdraw from signups |
| `/coffee status` | Check your signup status and current match |
| `/coffee complete` | Log your coffee chat as done (manual fallback) |
| `/coffee leaderboard` | See top coffee chat participants |
| `/coffee help` | See how the bot works and all commands |
| `/coffee report @user` | Report a no-show partner (goes to admin review) |
| `/coffee admin announce` | Publish or refresh the open signup post |
| `/coffee admin say <message>` | Post a custom message from the bot |
| `/coffee admin reset` | Clear all signups |
| `/coffee admin list` | View current week's signups |
| `/coffee admin match [force:true]` | Manually trigger matching (force required if completions/reports already exist) |
| `/coffee admin schedule [day] [start_hour] [end_hour]` | View or update your server's weekly schedule |
| `/coffee admin role-panel [channel]` | Post ☕ reaction panel for Coffee-Chatters role opt-in |
| `/coffee admin punish @user` | Apply a no-show penalty after reviewing a report |
| `/coffee admin dismiss-report <report_id>` | Dismiss a pending no-show report |
| `/coffee admin unpunish @user` | Remove a user's penalty |
| `/coffee admin force-pair` | Manually create a pairing |
| `/coffee admin add-signup @user <timezone>` | Add someone to the signup pool |

## Hosting Setup (Bot Operators)

### Discord access

Leave all privileged intents off. The bot uses only Guilds, Guild Voice States, and Guild Message Reactions. Matching checks each signup by ID. The ☕ panel needs Manage Roles and a bot role above the role it assigns. The panel opts members into notifications. Members still use `/coffee join` during the weekly signup window.

### Environment Variables

Only 4 environment variables needed:

```env
DISCORD_TOKEN=your_bot_token
DISCORD_CLIENT_ID=your_application_id
SUPABASE_URL=your_supabase_url
SUPABASE_SERVICE_KEY=your_server_side_service_role_key
TZ=America/Chicago
```

### Database Setup

1. For an existing multi-server install, run `database-weekly.sql` and then `database-matching.sql` in Supabase before deploying this release. It needs the original tables with `created_at` timestamps on signups, pairings and reports. Earlier single-server installations need `database-migration.sql` first.
2. Use a Supabase server secret or service role key. Public keys cannot access the bot tables. Keep the secret out of Git and all client apps.
3. Run a persistent Node.js worker on Railway or another host. Keep the bot above its notification role. Give it View Channel, Send Messages, Embed Links and Manage Roles. Use Read Message History for the reaction panel.
4. Monitor the Railway logs. The bot privately alerts the Discord application owner after a sustained disconnect or three errors of the same type in ten minutes. Repeat alerts are limited to once per type every 30 minutes. Delivery requires working Discord REST access and open DMs. A stopped worker can only report a missed heartbeat after recovery.

### Installation

```bash
npm install
npm test
npm start
```

## Weekly Schedule (Central Time)

Each server has its own schedule:

- **Signup announcement + signup window open** at configured `day + start_hour`
- **Matching runs** at configured `day + end_hour`
- **Reminder DMs** run 2 days after signup day at **10:00 AM CT**
- **Weekly reset** starts Monday at midnight CT. Only signups and matches from the same server and Central calendar week count. Cleanup runs on the first successful poll of the new week.
- The worker polls every minute, on startup and after reconnection. It catches up during an open signup window, resumes missed matching within the week, and retries unfinished match posts without reshuffling. A crashed worker's job claim expires after ten minutes. Reminders do not cross the Monday reset.

Use `/coffee admin schedule` to view the current schedule, or set `day`, `start_hour`, and/or `end_hour` to change it for holidays and special weeks.

> **Defaults:** New servers still use the default schedule in `src/config.js` until changed with `/coffee admin schedule`.

## Architecture

- **Multi-tenant**: All server-specific settings stored in `guild_settings` table
- **Global commands**: Slash commands registered globally (work in any server)
- **Per-guild data**: Profiles, signups, pairings, and history are isolated per server

