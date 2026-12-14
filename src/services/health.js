// Keep diagnostics in Railway. Owner DMs contain only a short, fixed description.
const lastSent = new Map();
const failures = new Map();
const cooldown = 30 * 60_000;

export async function alertOwner(client, reason) {
  if (!client || Date.now() - (lastSent.get(reason) ?? -Infinity) < cooldown) return;
  lastSent.set(reason, Date.now());
  try {
    const app = client.application?.owner ? client.application : await client.application.fetch();
    const ownerId = app.owner?.ownerId ?? app.owner?.id;
    if (!ownerId) throw new Error('Discord app owner unavailable');
    await client.users.send(ownerId, {
      content: `☕ **Coffee Chat Barista**\n${reason}\nCheck the Railway logs and verify /coffee status.`,
      allowedMentions: { parse: [] }
    });
  } catch (error) {
    console.error('Could not DM the app owner:', error.message);
    lastSent.delete(reason);
  }
}

export function recordFailure(client, reason, error) {
  console.error(reason, error?.code ?? error?.name ?? 'unknown error');
  const now = Date.now();
  const recent = (failures.get(reason) ?? []).filter(time => now - time < 10 * 60_000);
  recent.push(now);
  failures.set(reason, recent.slice(-3));
  if (recent.length >= 3) void alertOwner(client, reason);
}

export function initializeHealth(client) {
  let disconnectTimer;
  const checkConnection = () => {
    if (disconnectTimer) return;
    disconnectTimer = setTimeout(() => {
      disconnectTimer = null;
      if (!client.isReady()) void alertOwner(client, 'Discord has been disconnected for over a minute.');
    }, 60_000);
    disconnectTimer.unref?.();
  };
  client.on('shardDisconnect', checkConnection);
  client.on('shardResume', () => {
    clearTimeout(disconnectTimer);
    disconnectTimer = null;
  });
  client.on('shardReconnecting', checkConnection);
  client.on('shardError', error => recordFailure(client, 'Repeated Discord connection errors.', error));
}
