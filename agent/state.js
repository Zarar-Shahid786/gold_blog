import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "data");
const stateFile = path.join(dataDir, "state.json");
const lockFile = path.join(dataDir, "agent.lock");

// A round is given this long before another process may assume it died holding
// the lock. Longer than the slowest plausible round, shorter than a day.
const LOCK_STALE_MS = 15 * 60 * 1000;

// Drafts that were paid for but could not be published are kept so they can be
// published later for free. Cap the queue so a long outage cannot grow it forever.
const MAX_QUEUED_DRAFTS = 40;

export const OUTCOME = {
  PUBLISHED: "published",      // generated and saved to the blog API
  QUEUED: "queued",            // generated, but the blog API would not take it yet
  REJECTED: "rejected",        // generated, but the draft failed the quality checks
  FAILED: "failed",            // the Gemini call itself failed
  SKIPPED_BUDGET: "skipped-budget",  // daily call cap or gateway budget reached
  SKIPPED_AUTH: "skipped-auth",      // API key invalid or model not allowed
  ATTEMPTING: "attempting"     // written before the call; a crash leaves this behind
};

function blankState(day) {
  return {
    day,
    keywords: {},        // { "0": "term" } — the day's keyword per slot, so all 8 languages match
    attempts: {},        // { "en": { outcome, detail, at } } — one entry per language per day
    apiCalls: 0,         // every outbound Gemini request, counted before it is sent
    fatalReason: "",     // set on 401/403; cleared automatically on the next day
    unpublished: []      // drafts already paid for, waiting for the blog API
  };
}

/**
 * Reads the day's state from disk. A change of calendar date resets every daily
 * counter and block, which is what makes "retry tomorrow, never again today" hold
 * across restarts, crashes and deploys.
 */
export async function loadState(day) {
  let saved = null;
  try {
    saved = JSON.parse(await readFile(stateFile, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  if (!saved || typeof saved !== "object") return blankState(day);

  if (saved.day !== day) {
    const fresh = blankState(day);
    // Paid-for drafts outlive the day; everything else starts clean.
    fresh.unpublished = Array.isArray(saved.unpublished)
      ? saved.unpublished.slice(-MAX_QUEUED_DRAFTS)
      : [];
    return fresh;
  }

  return {
    ...blankState(day),
    ...saved,
    keywords: { ...(saved.keywords || {}) },
    attempts: { ...(saved.attempts || {}) },
    unpublished: Array.isArray(saved.unpublished) ? saved.unpublished : []
  };
}

export async function saveState(state) {
  await mkdir(dataDir, { recursive: true });
  if (state.unpublished.length > MAX_QUEUED_DRAFTS) {
    state.unpublished = state.unpublished.slice(-MAX_QUEUED_DRAFTS);
  }
  await writeFile(stateFile, JSON.stringify(state, null, 2));
}

/**
 * Only one round may be in flight at a time, even across separate processes —
 * two PM2 instances of the same app would otherwise each buy a full round.
 * `wx` makes the create atomic, so exactly one caller can win the race.
 * Returns a release function, or null when another process holds the lock.
 */
export async function acquireLock() {
  await mkdir(dataDir, { recursive: true });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await writeFile(lockFile, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: "wx" });
      return async () => { await rm(lockFile, { force: true }); };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;

      // Someone holds it. Take it over only once it is clearly abandoned.
      let age = 0;
      try {
        age = Date.now() - (await stat(lockFile)).mtimeMs;
      } catch {
        continue; // it vanished between the two calls; try to claim it again
      }
      if (age < LOCK_STALE_MS) return null;
      await rm(lockFile, { force: true });
    }
  }
  return null;
}

export function wasAttemptedToday(state, langCode) {
  return Boolean(state.attempts[langCode]);
}

export function markAttempt(state, langCode, outcome, detail = "") {
  state.attempts[langCode] = {
    outcome,
    detail: String(detail || "").slice(0, 300),
    at: new Date().toISOString()
  };
}

export function describeAttempts(state) {
  const counts = new Map();
  for (const entry of Object.values(state.attempts)) {
    counts.set(entry.outcome, (counts.get(entry.outcome) || 0) + 1);
  }
  if (!counts.size) return "nothing attempted";
  return [...counts.entries()].map(([outcome, n]) => `${n} ${outcome}`).join(", ");
}

/**
 * The hard spending limit. reserve() is called immediately before every outbound
 * request and the counter is written to disk first, so a crash mid-request can
 * never give back a call that was already spent.
 */
export function createBudget(state, maxCalls, persist) {
  return {
    async reserve() {
      if (state.apiCalls >= maxCalls) {
        const error = new Error(
          `Daily Gemini call cap reached (${maxCalls}). No more calls will be made today.`
        );
        error.capped = true;
        throw error;
      }
      state.apiCalls += 1;
      await persist();
    },
    get used() {
      return state.apiCalls;
    },
    get max() {
      return maxCalls;
    }
  };
}
