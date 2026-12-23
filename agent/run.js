import {
  calendarDate,
  clockInZone,
  dayIndex,
  displayDate,
  loadConfig,
  withinPostingWindow
} from "./config.js";
import { createGemini } from "./gemini.js";
import { publishWithRetries } from "./publish.js";
import {
  draftProblems,
  findDuplicatePost,
  normalizeTitle,
  pickKeywordForSlot,
  refreshKeywords,
  writePost
} from "./research.js";
import { readKeywords, readPosts, writeKeywords, writePosts } from "./store.js";
import {
  OUTCOME,
  acquireLock,
  createBudget,
  describeAttempts,
  loadState,
  markAttempt,
  saveState,
  wasAttemptedToday
} from "./state.js";

// Curated high-resolution photography placeholders matched to each Gold Hunter topic cluster
const CLUSTER_IMAGES = {
  jeeto: [
    "https://images.unsplash.com/photo-1578269174936-2709b6aeb913?auto=format&fit=crop&w=1080&q=80",
    "https://images.unsplash.com/photo-1709308702276-ace0fd6eff52?auto=format&fit=crop&w=1080&q=80",
    "https://images.unsplash.com/photo-1677640724372-adb865d29aa8?auto=format&fit=crop&w=1080&q=80"
  ],
  scan: [
    "https://images.unsplash.com/photo-1624365169364-0640dd10e180?auto=format&fit=crop&w=1080&q=80",
    "https://images.unsplash.com/photo-1621755313473-b9d6703e3291?auto=format&fit=crop&w=1080&q=80",
    "https://images.unsplash.com/photo-1624365168056-daf44387e2ae?auto=format&fit=crop&w=1080&q=80"
  ],
  puzzle: [
    "https://images.unsplash.com/photo-1738830260465-6d1aead840f1?auto=format&fit=crop&w=1080&q=80",
    "https://images.unsplash.com/photo-1646950887163-25b5bff58eed?auto=format&fit=crop&w=1080&q=80",
    "https://images.unsplash.com/photo-1784064857498-1c2396827f2b?auto=format&fit=crop&w=1080&q=80"
  ],
  cashout: [
    "https://images.unsplash.com/photo-1610375461246-83df859d849d?auto=format&fit=crop&w=1080&q=80",
    "https://images.unsplash.com/photo-1632113988284-31334b398e10?auto=format&fit=crop&w=1080&q=80",
    "https://images.unsplash.com/photo-1764407395696-495d7fb7fc71?auto=format&fit=crop&w=1080&q=80"
  ]
};

// Publishing a draft costs nothing, so a few are flushed on every tick. The limit
// keeps a tick short when the blog API has been down for a while.
const FLUSH_PER_TICK = 5;

let lastLog = "";

/**
 * One pass of the agent. Safe to call every minute: every expensive step is behind
 * a check that reads persisted state, so repeated calls on the same day cost nothing.
 *
 * The contract this function keeps:
 *   - one Gemini draft call per language per day, never a second one
 *   - a language is written down as attempted BEFORE its call is sent, so a crash,
 *     a restart or a deploy can never buy that language a second attempt today
 *   - auth failures and budget refusals stop the whole day immediately
 *   - a draft that was paid for but could not be published is kept and published later
 *   - the next calendar day starts clean
 */
export async function runDue({ ignoreClock = false } = {}) {
  const config = loadConfig();
  if (!config.apiKey) {
    throw new Error("Set GEMINI_API_KEY in .env");
  }

  const today = calendarDate(config.timezone);
  const state = await loadState(today);
  const persist = () => saveState(state);
  const posts = await readPosts();

  // ── 1. Free work first: publish drafts that were already paid for ──────────
  if (state.unpublished.length) {
    const flushed = await flushQueuedDrafts(config, state, posts);
    if (flushed > 0) {
      await writePosts(posts);
      await persist();
    }
  }

  // ── 2. Is there anything left to do today? ─────────────────────────────────
  const pending = outstandingJobs(config, state);
  if (!pending.length) {
    log(
      `[gemini-agent] ${today}: finished — ${describeAttempts(state)}; ` +
      `${state.apiCalls}/${config.maxApiCallsPerDay} Gemini calls used. Next round tomorrow.`
    );
    return { status: "done", apiCalls: state.apiCalls };
  }

  if (state.fatalReason) {
    log(`[gemini-agent] ${today}: stopped for today — ${state.fatalReason} Fix it, then it retries tomorrow.`);
    return { status: "blocked", apiCalls: state.apiCalls };
  }

  if (state.apiCalls >= config.maxApiCallsPerDay) {
    log(`[gemini-agent] ${today}: daily call cap reached (${config.maxApiCallsPerDay}). Next round tomorrow.`);
    await blockRemaining(state, pending, { outcome: OUTCOME.SKIPPED_BUDGET, reason: "daily call cap reached" }, persist);
    return { status: "blocked", apiCalls: state.apiCalls };
  }

  // ── 3. Clock ───────────────────────────────────────────────────────────────
  const clock = clockInZone(config.timezone);
  if (!ignoreClock && !withinPostingWindow(clock, config.startHour, config.endHour)) {
    log(
      `[gemini-agent] ${today} ${clockLabel(clock)}: outside the posting window ` +
      `(${pad(config.startHour)}:00–${pad(config.endHour)}:59). ${pending.length} post(s) pending.`
    );
    return { status: "waiting", apiCalls: state.apiCalls };
  }

  // ── 4. Past this line, Gemini calls may be spent ───────────────────────────
  // One round at a time across the whole machine, so a second copy of the app
  // cannot buy a parallel round of its own.
  const release = await acquireLock();
  if (!release) {
    log("[gemini-agent] Another process is already running today's round; standing down.");
    return { status: "locked", apiCalls: state.apiCalls };
  }

  try {
    return await spendRound({ config, state, posts, pending, persist, today });
  } finally {
    await release();
  }
}

async function spendRound({ config, state, posts, pending, persist, today }) {
  const budget = createBudget(state, config.maxApiCallsPerDay, persist);
  const gemini = createGemini({
    apiKey: config.apiKey,
    model: config.model,
    baseUrl: config.geminiBaseUrl,
    budget
  });

  let keywordStore;
  try {
    const refreshed = await refreshKeywords(gemini, await readKeywords(), today);
    keywordStore = refreshed.store;
    await writeKeywords(keywordStore);
    if (refreshed.added > 0) {
      console.log(`[gemini-agent] Saved ${refreshed.added} keyword(s). Bank size: ${keywordStore.keywords.length}`);
    }
  } catch (error) {
    const stop = stopReason(error);
    if (stop) {
      console.error(`[gemini-agent] ${error.message} Nothing more will be tried today.`);
      await blockRemaining(state, pending, stop, persist);
      return { status: "blocked", apiCalls: state.apiCalls };
    }
    // A soft failure here is survivable: carry on with the keyword bank on disk.
    console.warn(`[gemini-agent] Keyword refresh failed, using the saved bank: ${error.message}`);
    keywordStore = await readKeywords();
  }

  if (!keywordStore?.keywords?.length) {
    console.error("[gemini-agent] Keyword bank is empty; nothing can be written today.");
    await blockRemaining(state, pending, { outcome: OUTCOME.FAILED, reason: "keyword bank empty" }, persist);
    return { status: "blocked", apiCalls: state.apiCalls };
  }

  const titlesByLang = await knownTitles(config, posts);

  let published = 0;
  let unusable = 0;

  for (const job of pending) {
    if (state.apiCalls >= config.maxApiCallsPerDay) {
      await blockRemaining(state, pending, { outcome: OUTCOME.SKIPPED_BUDGET, reason: "daily call cap reached" }, persist);
      break;
    }

    const keyword = keywordForSlot(state, keywordStore, posts, today, job.index);
    if (!keyword) {
      markAttempt(state, job.key, OUTCOME.FAILED, "no keyword available");
      await persist();
      unusable += 1;
      continue;
    }

    const rotation = dayIndex(today) + job.index;
    const clusterImages = CLUSTER_IMAGES[keyword.cluster] || CLUSTER_IMAGES.jeeto;
    const image = clusterImages[rotation % clusterImages.length];
    const category = rotation % 2 === 0 ? "Trending" : "New";
    const known = titlesByLang.get(job.language.code) || [];

    // Written down before a single token is spent. This is the line that makes
    // "never twice in one day" survive a crash, a restart or a redeploy.
    markAttempt(state, job.key, OUTCOME.ATTEMPTING, keyword.term);
    await persist();

    try {
      // Exactly one draft call. No retry, no second attempt — by design.
      const draft = await writePost(gemini, {
        keyword,
        language: job.language,
        existingPosts: known,
        angle: keyword.reason
      });

      const problems = draftProblems({
        title: draft.title,
        subtitle: draft.subtitle,
        paragraphs: draft.paragraphs,
        html: draft.html,
        language: job.language
      });
      const duplicateOf = findDuplicatePost(draft, known);

      if (!draft.html || !draft.title || problems.length || duplicateOf) {
        const why = [
          draft.title ? "" : "title missing",
          draft.html ? "" : "article HTML missing",
          ...problems,
          duplicateOf ? `too similar to "${duplicateOf}"` : ""
        ].filter(Boolean).join("; ");
        markAttempt(state, job.key, OUTCOME.REJECTED, why);
        unusable += 1;
        console.error(`[gemini-agent] [${job.language.code}] Draft unusable, skipped until tomorrow: ${why}`);
        continue;
      }

      const payload = {
        title: clip(draft.title, 120),
        subtitle: clip(draft.subtitle, 255),
        readTime: readTime(draft.paragraphs),
        date: displayDate(config.timezone),
        category,
        lang: job.language.code,
        tags: ["All", category, ...draft.seoTags],
        image,
        content: draft.html
      };
      const meta = {
        date: today,
        slotIndex: job.index,
        lang: job.language.code,
        keyword: keyword.term,
        reasoning: draft.reasoning
      };

      const result = await publishOrQueue(config, state, payload, meta);

      if (result.published) {
        posts.push({
          ...meta,
          id: result.id,
          title: payload.title,
          subtitle: payload.subtitle
        });
        await writePosts(posts);
        known.push({ title: payload.title, subtitle: payload.subtitle });
        markAttempt(state, job.key, OUTCOME.PUBLISHED, payload.title);
        published += 1;
        console.log(`[gemini-agent] [${job.language.code}] Posted id ${result.id}: ${payload.title}`);
      } else {
        // The article exists and was paid for; it is queued, not thrown away,
        // and no new Gemini call will be spent to recreate it.
        markAttempt(state, job.key, OUTCOME.QUEUED, result.reason);
        unusable += 1;
        console.error(
          `[gemini-agent] [${job.language.code}] Blog API would not take the post (${result.reason}). ` +
          `Draft saved; it will be published without another Gemini call.`
        );
      }
    } catch (error) {
      const stop = stopReason(error);
      if (stop) {
        markAttempt(state, job.key, stop.outcome, error.message);
        console.error(`[gemini-agent] ${error.message} Nothing more will be tried today.`);
        await blockRemaining(state, pending, stop, persist);
        break;
      }
      markAttempt(state, job.key, OUTCOME.FAILED, error.message);
      unusable += 1;
      console.error(`[gemini-agent] [${job.language.code}] Failed, skipped until tomorrow: ${error.message}`);
    } finally {
      await persist();
    }
  }

  lastLog = "";
  console.log(
    `[gemini-agent] ${today} round: ${published} published, ${unusable} not published, ` +
    `${state.apiCalls}/${config.maxApiCallsPerDay} Gemini calls used.`
  );
  return { status: "ran", published, unusable, apiCalls: state.apiCalls };
}

/** Every (language, slot) pair that has not been written down as attempted today. */
function outstandingJobs(config, state) {
  const jobs = [];
  for (let index = 0; index < config.blogsPerDay; index += 1) {
    for (const language of config.languages) {
      const key = `${language.code}#${index}`;
      if (!wasAttemptedToday(state, key)) jobs.push({ key, language, index });
    }
  }
  return jobs;
}

/**
 * Classifies an error that must end the day rather than move to the next language.
 * Returns null for ordinary failures, which only cost that one language its turn.
 */
function stopReason(error) {
  if (error?.capped) {
    return { outcome: OUTCOME.SKIPPED_BUDGET, reason: error.message, fatal: false };
  }
  if (error?.fatal || error?.status === 401 || error?.status === 403) {
    return { outcome: OUTCOME.SKIPPED_AUTH, reason: error.message, fatal: true };
  }
  if (error?.status === 429) {
    return { outcome: OUTCOME.SKIPPED_BUDGET, reason: error.message, fatal: false };
  }
  return null;
}

/** Closes the day for every job that has not produced a result yet. */
async function blockRemaining(state, jobs, stop, persist) {
  for (const job of jobs) {
    const current = state.attempts[job.key];
    if (current && current.outcome !== OUTCOME.ATTEMPTING) continue;
    markAttempt(state, job.key, stop.outcome, stop.reason);
  }
  if (stop.fatal) state.fatalReason = stop.reason;
  await persist();
}

/** The day's keyword for a slot: picked once, then reused by every language. */
function keywordForSlot(state, store, posts, today, index) {
  const saved = state.keywords[index];
  if (saved) {
    const match = store.keywords.find((item) => normalizeTitle(item.term) === normalizeTitle(saved));
    if (match) return match;
  }
  const picked = pickKeywordForSlot(store.keywords, posts, today, dayIndex(today) + index);
  if (picked) state.keywords[index] = picked.term;
  return picked;
}

async function publishOrQueue(config, state, payload, meta) {
  try {
    const result = await publishWithRetries(config.apiBase, payload);
    return { published: true, id: result.data?.id ?? null };
  } catch (error) {
    state.unpublished.push({
      day: state.day,
      payload,
      meta,
      lastError: String(error.message || error).slice(0, 200),
      at: new Date().toISOString()
    });
    return { published: false, reason: error.message };
  }
}

/** Retries the paid-for backlog. Costs no Gemini calls, only local HTTP. */
async function flushQueuedDrafts(config, state, posts) {
  const batch = state.unpublished.slice(0, FLUSH_PER_TICK);
  const stillQueued = state.unpublished.slice(FLUSH_PER_TICK);
  let published = 0;

  for (const entry of batch) {
    try {
      const result = await publishWithRetries(config.apiBase, entry.payload, { attempts: 1 });
      posts.push({
        ...entry.meta,
        id: result.data?.id ?? null,
        title: entry.payload.title,
        subtitle: entry.payload.subtitle
      });
      published += 1;
      console.log(`[gemini-agent] Published a queued draft (no Gemini call): ${entry.payload.title}`);
    } catch (error) {
      entry.lastError = String(error.message || error).slice(0, 200);
      stillQueued.push(entry);
    }
  }

  state.unpublished = stillQueued;
  return published;
}

/**
 * Titles already live, per language, so the model can be told what not to repeat.
 * Falls back to the local record if the blog API cannot be reached — a missing
 * list is not worth losing a day's posting over.
 */
async function knownTitles(config, posts) {
  let live = [];
  try {
    const response = await fetch(`${config.apiBase}/api/blogs`, { signal: AbortSignal.timeout(20000) });
    const body = await response.json().catch(() => ({}));
    if (response.ok && body.success !== false && Array.isArray(body.data)) {
      live = body.data;
    }
  } catch (error) {
    console.warn(`[gemini-agent] Could not read existing blogs (${error.message}); using the local record.`);
  }

  const byLang = new Map();
  for (const language of config.languages) {
    const fromDb = live
      .filter((blog) => (blog.lang || "en") === language.code)
      .map((blog) => ({ title: blog.title, subtitle: blog.subtitle || "" }));
    const fromDisk = posts
      .filter((post) => (post.lang || "en") === language.code)
      .map((post) => ({ title: post.title, subtitle: post.subtitle || "" }));
    byLang.set(language.code, uniquePosts([...fromDisk, ...fromDb]));
  }
  return byLang;
}

function uniquePosts(entries) {
  const seen = new Set();
  const unique = [];
  for (const entry of entries) {
    const key = normalizeTitle(entry?.title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push({ title: entry.title, subtitle: entry.subtitle || "" });
  }
  return unique;
}

function readTime(paragraphs) {
  const words = paragraphs.join(" ").split(/\s+/).filter(Boolean).length;
  return `${Math.max(2, Math.round(words / 180))} min read`;
}

function clip(value, max) {
  const text = String(value || "").trim();
  if (text.length <= max) return text;
  return text.slice(0, max - 3).trim();
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function clockLabel(clock) {
  return `${pad(clock.hour)}:${pad(clock.minute)}`;
}

function log(message) {
  if (message === lastLog) return;
  lastLog = message;
  console.log(message);
}
