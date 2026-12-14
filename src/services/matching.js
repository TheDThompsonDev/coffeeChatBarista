import { RESTJSONErrorCodes } from 'discord.js';
import blossom from 'edmonds-blossom-fixed';
import { getMatchHistory } from './database.js';
import { VC_CONFIG } from '../config.js';
import { currentWeek } from '../utils/timezones.js';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
// Exhaustive trio optimization requires O(n²) solves. Above this size keep
// the same new-partner coverage objective with a single weighted solve.
const EXACT_TRIO_LIMIT = 35;

function pairKey(a, b) {
  return a < b ? a + ':' + b : b + ':' + a;
}

function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

// Each priority outweighs the sum of all lower priorities for the whole pool.
// Count new partners per person, so a trio with one repeat can still benefit all three.
function scoreGroups(people, history) {
  const lastMet = new Map(history.map(row => [pairKey(row.user_a, row.user_b), row.last_week]));
  const monday = Date.parse(currentWeek());
  const n = people.length;
  // Even the oldest repeat earns less than 10,000 points.
  const regionalBonus = (n + 1) * 10_000;
  const newLink = (n + 1) * regionalBonus;
  const newPerson = (n + 1) * newLink;
  const links = people.map(a => people.map(b => {
    const previous = lastMet.get(pairKey(a.user_id, b.user_id));
    const local = a.timezone_region === b.timezone_region;
    if (!previous) return { fresh: true, score: newLink + (local ? regionalBonus : 0) };
    const weeks = Math.max(0, (monday - Date.parse(previous)) / WEEK_MS);
    // Prefer older repeats. Penalize consecutive weeks most heavily.
    const age = Math.min(4000, Math.floor(weeks));
    return { fresh: false, score: age * 2 + (weeks > 1 ? 1500 : 0) + Number(local) };
  }));

  function pair(i, j) {
    const link = links[i][j];
    return link.score + (link.fresh ? 2 * newPerson : 0);
  }

  function trio(i, j, k) {
    const a = links[i][j], b = links[i][k], c = links[j][k];
    const newPeople = Number(a.fresh || b.fresh) + Number(a.fresh || c.fresh) + Number(b.fresh || c.fresh);
    return a.score + b.score + c.score + newPeople * newPerson;
  }

  // Among maximum sets of fresh pairs, reserve a person who can still
  // meet someone new in a trio, even if they need to cross regions.
  const extraScore = i => links[i].some((link, j) => i !== j && link.fresh) ? newLink : 0;
  return { pair, trio, extraScore };
}

// Blossom considers all pairings together instead of committing the first
// available partner and potentially forcing a repeat at the end.
function solve(vertices, weight) {
  const edges = [];
  for (let i = 0; i < vertices.length; i++) {
    for (let j = i + 1; j < vertices.length; j++) {
      edges.push([i, j, weight(vertices[i], vertices[j])]);
    }
  }
  const mates = blossom(edges, true);
  const groups = [];
  let score = 0;
  for (let i = 0; i < vertices.length; i++) {
    const j = mates[i];
    if (j == null || j < 0 || j === i || mates[j] !== i) throw new Error('Incomplete coffee chat matching');
    if (j < i) continue;
    const a = vertices[i], b = vertices[j];
    score += weight(a, b);
    groups.push([a, b]);
  }
  return { groups, score };
}

function oddGroups(indices, scores) {
  const { pair, trio, extraScore } = scores;
  // Contract two people into a single vertex. Its match supplies the third
  // member. Trying each possible core pair covers every possible trio.
  if (indices.length <= EXACT_TRIO_LIMIT) {
    let best = null;
    for (const a of indices) {
      for (const b of indices) {
        if (b <= a) continue;
        const rest = indices.filter(i => i !== a && i !== b);
        const solution = solve([-1, ...rest], (i, j) => i === -1 ? trio(a, b, j) : pair(i, j));
        if (!best || solution.score > best.score) {
          solution.groups[0] = [a, b, solution.groups[0][1]];
          best = solution;
        }
      }
    }
    return best.groups;
  }

  // For larger events use one solve, then try every placement of the extra
  // member. Favor leaving someone with a new option for that spot: a trio
  // can cover at most one more person than the best set of disjoint pairs.
  const solution = solve([-1, ...indices], (i, j) => i === -1 ? extraScore(j) : pair(i, j));
  const [, extra] = solution.groups.shift();
  let best = -Infinity, target;
  for (const group of solution.groups) {
    const [a, b] = group;
    const gain = trio(a, b, extra) - pair(a, b);
    if (gain > best) {
      best = gain;
      target = group;
    }
  }
  target.push(extra);
  return solution.groups;
}

export function createMatches(signups, history) {
  if (signups.length < 2) return [];
  const people = shuffle([...signups]);
  const scores = scoreGroups(people, history);
  const indices = people.map((_, i) => i);
  const groups = indices.length % 2 ? oddGroups(indices, scores) : solve(indices, scores.pair).groups;
  return groups.map(([a, b, c], index) => {
    const number = String(index % VC_CONFIG.totalVCs + 1).padStart(2, '0');
    return {
      user_a: people[a].user_id,
      user_b: people[b].user_id,
      ...(c !== undefined && { user_c: people[c].user_id }),
      assigned_vc: VC_CONFIG.vcNamePrefix + number,
      ...(index >= VC_CONFIG.totalVCs && { needsCoordination: true })
    };
  });
}

export async function runMatching(guildId, eligibleSignups) {
  return createMatches(eligibleSignups, await getMatchHistory(guildId));
}

export function filterPenalized(signupsToFilter) {
  const currentTime = new Date();
  
  return signupsToFilter.filter(signup => {
    if (!signup.penalty_expires_at) {
      return true;
    }
    
    const penaltyExpiryDate = new Date(signup.penalty_expires_at);
    return penaltyExpiryDate <= currentTime;
  });
}

export async function filterLeftUsers(signupsToFilter, discordGuild) {
  const currentSignups = [];
  for (const signup of signupsToFilter) {
    try {
      // Without member events a cached entry can outlive the user's membership.
      await discordGuild.members.fetch({ user: signup.user_id, force: true });
      currentSignups.push(signup);
    } catch (error) {
      // Let the scheduler retry on outages or permission errors.
      if (error.code !== RESTJSONErrorCodes.UnknownMember) throw error;
      console.log(`User ${signup.user_id} has left the server, removing from signups`);
    }
  }
  return currentSignups;
}

