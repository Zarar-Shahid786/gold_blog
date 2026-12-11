import { calendarDate, clockInZone, daySlots, displayDate, loadConfig, slotIsDue } from "./config.js";
import { createGemini } from "./gemini.js";
import { publishWithRetries } from "./publish.js";
import { draftProblems, findDuplicatePost, normalizeTitle, pickKeywordForSlot, refreshKeywords, writePost } from "./research.js";
import { readKeywords, readPosts, writeKeywords, writePosts } from "./store.js";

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

let lastLog = "";

export async function runDue({ ignoreClock = false } = {}) {
  const config = loadConfig();
  if (!config.apiKey) {
    throw new Error("Set GEMINI_API_KEY in .env");
  }

  const today = calendarDate(config.timezone);
  const slots = daySlots(config.blogsPerDay, config.startHour, config.endHour);
  const posts = await readPosts();
  const targetPerLang = config.blogsPerDay;

  const missingLanguages = config.languages.filter(
    (lang) => posts.filter((post) => post.date === today && (post.lang || "en") === lang.code).length < targetPerLang
  );

  if (missingLanguages.length === 0) {
    log(`[gemini-agent] ${today}: all ${config.languages.length} languages have ${targetPerLang}/${targetPerLang} posts`);
    return { skipped: true, alreadyDone: true };
  }

  const clock = clockInZone(config.timezone);
  if (!ignoreClock && !slotIsDue(slots[0], clock)) {
    log(`[gemini-agent] ${today} ${clockLabel(clock)}: next daily batch at ${slots[0]} (${missingLanguages.length} languages pending)`);
    return { skipped: true };
  }

  const gemini = createGemini({
    apiKey: config.apiKey,
    model: config.model,
    baseUrl: config.geminiBaseUrl
  });

  const keywordResult = await refreshKeywords(gemini, await readKeywords(), today);
  await writeKeywords(keywordResult.store);
  if (keywordResult.added > 0) {
    console.log(
      `[gemini-agent] Saved ${keywordResult.added} keyword(s). Bank size: ${keywordResult.store.keywords.length}`
    );
  }

  const existingBlogs = await fetchExistingBlogs(config.apiBase);
  const postsByLang = new Map();
  for (const lang of config.languages) {
    const dbPosts = existingBlogs
      .filter((b) => (b.lang || "en") === lang.code)
      .map((b) => ({ title: b.title, subtitle: b.subtitle || "" }));
    const localPosts = posts
      .filter((p) => (p.lang || "en") === lang.code)
      .map((p) => ({ title: p.title, subtitle: p.subtitle || "" }));
    postsByLang.set(lang.code, uniquePosts([...localPosts, ...dbPosts]));
  }

  let lastBlog = null;
  let publishedCount = 0;
  let failedCount = 0;
  const attemptedTerms = new Set();

  for (let slotIndex = 0; slotIndex < targetPerLang; slotIndex += 1) {
    const slot = slots[slotIndex] || slots[0];
    const langsNeedingSlot = config.languages.filter(
      (lang) => posts.filter((post) => post.date === today && (post.lang || "en") === lang.code).length <= slotIndex
    );
    if (!langsNeedingSlot.length) continue;

    // Reuse the day's slot keyword if already picked by an earlier language, else pick a fresh one
    const existingSlotPost = posts.find(
      (post) => post.date === today && Number(post.slotIndex) === slotIndex && post.keyword
    );
    const keyword = existingSlotPost
      ? keywordResult.store.keywords.find((k) => normalizeTitle(k.term) === normalizeTitle(existingSlotPost.keyword)) ||
        pickKeywordForSlot(keywordResult.store.keywords, posts, today, slotIndex, attemptedTerms)
      : pickKeywordForSlot(keywordResult.store.keywords, posts, today, slotIndex, attemptedTerms);

    if (!keyword) throw new Error("Keyword bank is empty");
    attemptedTerms.add(normalizeTitle(keyword.term));

    const clusterImages = CLUSTER_IMAGES[keyword.cluster] || CLUSTER_IMAGES.jeeto;
    const image = clusterImages[slotIndex % clusterImages.length];
    const category = slotIndex % 2 === 0 ? "Trending" : "New";

    console.log(`[gemini-agent] ${today} slot ${slotIndex + 1}/${targetPerLang} (${keyword.cluster}): "${keyword.term}"`);

    for (const language of langsNeedingSlot) {
      const langPosts = postsByLang.get(language.code) || [];
      try {
        const draft = await draftUntilValid(gemini, {
          keyword,
          language,
          existingPosts: langPosts,
          angle: keyword.reason
        });

        const payload = {
          title: clip(draft.title, 120),
          subtitle: clip(draft.subtitle, 255),
          readTime: readTime(draft.paragraphs),
          date: displayDate(config.timezone),
          category,
          lang: language.code,
          tags: ["All", category, ...draft.seoTags],
          image,
          content: draft.html
        };

        const published = await publishWithRetries(config.apiBase, payload);
        posts.push({
          date: today,
          slot,
          slotIndex,
          lang: language.code,
          id: published.data?.id ?? null,
          title: payload.title,
          subtitle: payload.subtitle,
          keyword: keyword.term,
          reasoning: draft.reasoning
        });
        langPosts.push({ title: payload.title, subtitle: payload.subtitle });
        postsByLang.set(language.code, langPosts);
        await writePosts(posts);
        lastBlog = published.data;
        publishedCount += 1;
        console.log(`[gemini-agent] [${language.code}] Posted id ${published.data?.id}: ${payload.title}`);
      } catch (error) {
        if (error.fatal || error.status === 401 || error.status === 403 || error.status === 429) {
          throw error;
        }
        failedCount += 1;
        console.error(`[gemini-agent] [${language.code}] Failed for "${keyword.term}": ${error.message}`);
      }
    }
  }

  lastLog = "";
  console.log(`[gemini-agent] ${today} round finished: ${publishedCount} published, ${failedCount} failed.`);
  return { skipped: false, publishedCount, failedCount, blog: lastBlog };
}

async function draftUntilValid(gemini, context) {
  let problem = "";

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const draft = await writePost(gemini, { ...context, previous: problem });
    const issues = draftProblems({
      title: draft.title,
      subtitle: draft.subtitle,
      paragraphs: draft.paragraphs,
      html: draft.html,
      language: context.language
    });
    const similarTo = findDuplicatePost(draft, context.existingPosts);

    if (draft.html && !issues.length && draft.title && !similarTo) {
      return draft;
    }

    problem = [
      draft.html ? "" : "article HTML is missing",
      ...issues,
      similarTo ? `too similar to existing post "${similarTo}" — write a completely different title and angle` : ""
    ].filter(Boolean).join("; ");
    console.error(`[gemini-agent] [${context.language.code}] Draft rejected (attempt ${attempt}): ${problem}`);
  }

  throw new Error(`Draft was not publishable: ${problem}`);
}

async function fetchExistingBlogs(apiBase) {
  const response = await fetch(`${apiBase}/api/blogs`, { signal: AbortSignal.timeout(20000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) {
    throw new Error(body.message || "Could not read existing blogs");
  }
  return Array.isArray(body.data) ? body.data : [];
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

function clockLabel(clock) {
  return `${String(clock.hour).padStart(2, "0")}:${String(clock.minute).padStart(2, "0")}`;
}

function log(message) {
  if (message === lastLog) return;
  lastLog = message;
  console.log(message);
}
