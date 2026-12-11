import { generateJson } from "./gemini.js";

export const CLUSTERS = ["jeeto", "scan", "puzzle", "cashout"];
const CLUSTER_SET = new Set(CLUSTERS);
const SEARCH_VERSION = 3;

const OFF_TOPIC_PATTERN = /\b(vr|virtual reality|coin roll|panning|sluice|troy ounce|spot price|bullion dealer|forex|casino|betting|roulette|lottery)\b/i;

function hasOffTopicTerms(text) {
  const cleaned = String(text || "").replace(/\b(?:no|not|never|without|zero|free\s+from|isn't|is\s+not)(?:\s+(?:a|any))?\s+gambling\b/gi, "");
  return OFF_TOPIC_PATTERN.test(cleaned) || /\bgambling\b/i.test(cleaned);
}

const SCRIPT_PATTERNS = {
  en: /[A-Za-z]{3,}/,
  ur: /[\u0600-\u06FF]{3,}/,
  hi: /[\u0900-\u097F]{3,}/,
  ta: /[\u0B80-\u0BFF]{3,}/,
  gu: /[\u0A80-\u0AFF]{3,}/,
  pa: /[\u0A00-\u0A7F]{3,}/,
  bn: /[\u0980-\u09FF]{3,}/,
  ar: /[\u0600-\u06FF]{3,}/
};

const HUNT_GOLD_PATTERNS = {
  en: /how to hunt gold/i,
  ur: /(?:گولڈ|سونا).*(?:ہنٹ کیسے|تلاش|ڈھونڈ)|how to hunt gold/i,
  hi: /(?:गोल्ड|सोना).*(?:हंट कैसे|खोज|ढूंढ)|how to hunt gold/i,
  ta: /(?:தங்கம்|கோல்ட்).*(?:வேட்டையாடுவது|தேடுவது|ஹண்ட் செய்வது)|how to hunt gold/i,
  gu: /(?:ગોલ્ડ|સોનું).*(?:હંટ કેવી|શોધ)|how to hunt gold/i,
  pa: /(?:ਗੋਲਡ|ਸੋਨਾ).*(?:ਹੰਟ ਕਿਵੇਂ|ਲੱਭ)|how to hunt gold/i,
  bn: /(?:গোল্ড|সোনা).*(?:হান্ট কীভাবে|খুঁজ)|how to hunt gold/i,
  ar: /(?:(?:البحث|تبحث|تصطاد|اصطياد|صيد|اكتشاف)\s+(?:عن\s+)?(?:الذهب|ذهب)|(?:الذهب|ذهب).*(?:البحث|تبحث|تصطاد|صيد|اكتشاف))|how to hunt gold/i
};

export const CORE_KEYWORDS = [
  {
    term: "khelo jeeto gold win prize guide",
    cluster: "jeeto",
    reason: "Matches home screen Khelo Jeeto branding and high-intent reward seekers"
  },
  {
    term: "play and win gold prizes free app",
    cluster: "jeeto",
    reason: "Captures mobile users searching for free win-gold reward apps"
  },
  {
    term: "jeeto gold rewards without investment",
    cluster: "jeeto",
    reason: "Targets zero-investment reward searchers across South Asian markets"
  },
  {
    term: "gold win daily prize challenge tips",
    cluster: "jeeto",
    reason: "High-intent query for daily reward challenges and prize winners"
  },
  {
    term: "scan and win gold hunter guide",
    cluster: "scan",
    reason: "Directly ranks for Gold Hunter's signature Scan & Win module"
  },
  {
    term: "how to scan and detect gold with phone",
    cluster: "scan",
    reason: "Popular how-to query driving installs from gold scanner searchers"
  },
  {
    term: "gold hunter treasure hunt tips for beginners",
    cluster: "scan",
    reason: "Beginner-friendly long-tail query tied to the Gold Hunter app"
  },
  {
    term: "best free gold detector app features",
    cluster: "scan",
    reason: "Attracts Google Play searchers comparing gold detector apps"
  },
  {
    term: "arrow puzzle game win gold rewards",
    cluster: "puzzle",
    reason: "Targets players looking for puzzle games that reward gold per level"
  },
  {
    term: "how to clear arrow puzzle levels faster",
    cluster: "puzzle",
    reason: "Helpful gameplay guide that brings puzzle players to Gold Hunter"
  },
  {
    term: "daily streak bonus gold hunter guide",
    cluster: "puzzle",
    reason: "Explains how daily play streaks boost gold prizes consistently"
  },
  {
    term: "play puzzle games earn gold prize free",
    cluster: "puzzle",
    reason: "Connects casual puzzle gaming with zero-cost gold rewards"
  },
  {
    term: "earn real money zero investment game",
    cluster: "cashout",
    reason: "High-volume query matching Gold Hunter's zero-investment promise"
  },
  {
    term: "how gold turns into real cash safely",
    cluster: "cashout",
    reason: "Explains Gold Hunter's transparent gold-to-cash withdrawal flow"
  },
  {
    term: "gold hunter cash out rules and limits",
    cluster: "cashout",
    reason: "Builds trust around payout reviews, fair play, and 1G withdrawal limit"
  },
  {
    term: "free reward app no deposit no card",
    cluster: "cashout",
    reason: "Separates Gold Hunter from paid or gambling apps in search results"
  }
];

export async function refreshKeywords(gemini, store, today) {
  const isCurrent =
    store.updatedOn === today &&
    store.searchVersion === SEARCH_VERSION &&
    Array.isArray(store.keywords) &&
    store.keywords.length >= CORE_KEYWORDS.length;

  if (isCurrent) {
    return { store, added: 0, addedTerms: [] };
  }

  // When upgrading from an older searchVersion, reset off-topic legacy keywords and seed CORE_KEYWORDS
  const baseKeywords =
    store.searchVersion === SEARCH_VERSION && Array.isArray(store.keywords)
      ? store.keywords.filter((item) => !OFF_TOPIC_PATTERN.test(item.term))
      : [];

  let merged = mergeKeywords(baseKeywords, CORE_KEYWORDS, today);

  try {
    const known = merged.keywords.map((item) => item.term).join(", ");
    const result = await generateJson(gemini, {
      search: true,
      temperature: 0.2,
      maxOutputTokens: 800,
      prompt: `Generate SEO long-tail search phrases for the "Gold Hunter" mobile app & website (Khelo Jeeto, Scan & Win, Arrow Puzzle Games, Daily Streak Rewards, Zero Investment Cash Out).

Return JSON only:
{
  "notes": "Short SEO trend summary under 400 characters.",
  "keywords": [
    { "term": "3 to 7 word search phrase", "cluster": "jeeto", "reason": "why users search this and how it drives app traffic" }
  ]
}

Rules:
- Return 8 phrases: 2 "jeeto" (khelo jeeto, win prize, gold win), 2 "scan" (scan and win, phone gold detector), 2 "puzzle" (arrow puzzle game, daily streak bonus), 2 "cashout" (earn real money zero investment, safe cash out).
- Never include VR, gold spot price, bullion trading, gold panning, coin roll hunting, gambling, betting, or casino.
- Do not repeat any phrase already saved: ${known}`
    });

    const incoming = Array.isArray(result.keywords) ? result.keywords : [];
    const extra = mergeKeywords(merged.keywords, incoming, today);
    merged = {
      keywords: extra.keywords,
      added: merged.added + extra.added,
      addedTerms: [...merged.addedTerms, ...extra.addedTerms]
    };

    return {
      store: {
        updatedOn: today,
        searchVersion: SEARCH_VERSION,
        notes: String(result.notes || "Focus on Khelo Jeeto, Win Gold, Prize, Scan & Win, Arrow Puzzles, and Zero Investment Cash Out.").slice(0, 500),
        keywords: merged.keywords
      },
      added: merged.added,
      addedTerms: merged.addedTerms
    };
  } catch (error) {
    if (error.fatal || error.status === 401 || error.status === 403 || error.status === 429) {
      throw error;
    }
    console.warn(`[gemini-agent] Keyword refresh fallback used: ${error.message}`);
    return {
      store: {
        updatedOn: today,
        searchVersion: SEARCH_VERSION,
        notes: "Focus on Khelo Jeeto, Win Gold, Prize, Scan & Win, Arrow Puzzles, and Zero Investment Cash Out.",
        keywords: merged.keywords
      },
      added: merged.added,
      addedTerms: merged.addedTerms
    };
  }
}

export function pickKeywordForSlot(keywords, posts, today, slotIndex, attemptedTerms = new Set()) {
  const cluster = CLUSTERS[slotIndex % CLUSTERS.length];
  const todayTerms = new Set(attemptedTerms);
  for (const post of posts) {
    if (post.date === today) {
      const key = normalizeTitle(post.keyword || "");
      if (key) todayTerms.add(key);
    }
  }

  const uses = new Map();
  for (const post of posts) {
    const key = normalizeTitle(post.keyword || "");
    if (key) uses.set(key, (uses.get(key) || 0) + 1);
  }

  const clusterPool = keywords.filter((item) => item.cluster === cluster);
  const candidates = (clusterPool.length ? clusterPool : keywords)
    .filter((item) => !todayTerms.has(normalizeTitle(item.term)))
    .sort((a, b) => (uses.get(normalizeTitle(a.term)) || 0) - (uses.get(normalizeTitle(b.term)) || 0));

  if (candidates.length) return candidates[0];

  const fallback = (clusterPool.length ? clusterPool : keywords)
    .slice()
    .sort((a, b) => (uses.get(normalizeTitle(a.term)) || 0) - (uses.get(normalizeTitle(b.term)) || 0));
  return fallback[0];
}

export async function writePost(gemini, { keyword, language, existingPosts = [], previous, angle }) {
  const correction = previous ? `\nFix these issues from the previous draft: ${previous}` : "";
  const huntPhrase = language.huntPhrase || "how to hunt gold";

  const draft = await generateJson(gemini, {
    temperature: 0.55,
    maxOutputTokens: 2400,
    json: true,
    prompt: `Write a unique, engaging, SEO-friendly blog article for the "Gold Hunter" website in ${language.name} (${language.script}).

Target SEO keyword concept: "${keyword.term}"
Topic cluster: ${keyword.cluster}
Search intent / angle: ${angle || keyword.reason || "High-intent users looking to play and win gold rewards safely"}
Popular local & brand SEO terms to weave in naturally: ${language.brandTerms}

Mandatory requirement for EVERY blog:
- Every article MUST clearly explain **how to hunt gold** inside Gold Hunter (e.g. using the Scan & Win detector module, clearing Arrow Puzzle levels, and maintaining daily streaks) and MUST naturally include the phrase "${huntPhrase}"${language.code === "en" ? "" : ` (and/or "how to hunt gold" where natural)`} plus a dedicated <h2> section focused on how to hunt gold for this topic.
- Make this article completely distinct in title, angle, structure, and examples from all previous posts — never repeat or paraphrase an existing post.

About Gold Hunter (ONLY use accurate site facts):
- Tagline: "Khelo. Jeeto. Gold Hunter Bano." — Earn real money with zero investment.
- Free on Google Play: free to download, free to play, no deposit, no card, no hidden fees, no gambling.
- Two ways to earn gold: (1) Scan & Win module (scan with phone to detect gold and add to treasure) and (2) Arrow Puzzle games (clear puzzle levels to win gold).
- Daily streak: play every day to keep a streak and earn +50 daily bonus gold.
- Cash out: turn gold into real money up to the 1G Gold maximum withdrawal limit; cash-out requests are reviewed under Fair Play rules (one account per person/device, no bots/emulators).
- Do NOT invent fake rupee/dollar conversion numbers, fake gold market spot prices, VR games, panning kits, or gambling promises.

Do NOT reuse or closely match any of these existing titles or topics:
${postBlock(existingPosts)}${correction}

Return JSON only:
{
  "reasoning": "One short sentence in English explaining the unique angle and SEO intent.",
  "title": "Unique SEO-friendly catchy title in ${language.name} (under 70 characters)",
  "subtitle": "Concise 1-sentence unique summary in ${language.name} with primary keyword (under 150 characters)",
  "seoTags": ["3 to 4 short SEO keywords/tags relevant to this post"],
  "html": "<p>Natural opening paragraph in ${language.name} introducing the topic and keyword...</p><h2>First Subheading</h2><p>Detailed helpful explanation...</p><h2>How to Hunt Gold (${huntPhrase})</h2><p>Practical step-by-step guidance on how to hunt gold via Scan &amp; Win and Arrow Puzzles...</p><ul><li>Actionable tip 1</li><li>Actionable tip 2</li><li>Actionable tip 3</li></ul><h2>Conclusion</h2><p>Clear closing takeaway inviting readers to download Gold Hunter free on Google Play.</p>"
}

Rules:
- Write title, subtitle, and full html content natively in ${language.name} (${language.script}). Do NOT write the main title in English when ${language.name} is not English (you may include "Gold Hunter" or "Khelo Jeeto" naturally, while keeping most of the title in ${language.script}).
- Use valid HTML tags only (<p>, <h2>, <h3>, <ul>, <li>, <strong>). At least two <h2> headings and at least 350 words/equivalent richness. No markdown fences.`
  });

  const html = articleHtml(draft);
  const paragraphs = html
    .replace(/<[^>]+>/g, "\n")
    .split(/\n+/)
    .map((item) => item.trim())
    .filter(Boolean);

  const seoTags = Array.isArray(draft.seoTags)
    ? draft.seoTags.map((t) => String(t).trim()).filter(Boolean).slice(0, 4)
    : [];

  return {
    title: String(draft.title || "").trim(),
    subtitle: String(draft.subtitle || "").trim(),
    reasoning: String(draft.reasoning || "").trim(),
    seoTags,
    html,
    paragraphs
  };
}

export function draftProblems({ title, subtitle, paragraphs, html = "", language }) {
  const problems = [];
  const text = paragraphs.join(" ").trim();

  if (!title) problems.push("title is missing");
  if (title.length > 90) problems.push("title is too long (keep under 80 characters)");
  if (!subtitle) problems.push("subtitle is missing");
  if (!html || (html.match(/<h2[\s>]/gi) || []).length < 2) {
    problems.push("html must contain at least two <h2> sections");
  }
  if (text.length < 300) problems.push("article content is too short");
  if (hasOffTopicTerms(text) || hasOffTopicTerms(title)) {
    problems.push("contains off-topic terms (VR, panning, coin roll, spot price, or gambling)");
  }

  const scriptRegex = SCRIPT_PATTERNS[language.code];
  if (scriptRegex && (!scriptRegex.test(title) || !scriptRegex.test(text))) {
    problems.push(`content must be written in ${language.name} (${language.script})`);
  }

  const huntRegex = HUNT_GOLD_PATTERNS[language.code];
  const huntPhrase = language.huntPhrase || "how to hunt gold";
  const hasHuntGuide = (huntRegex && huntRegex.test(text)) || text.includes(huntPhrase);
  if (!hasHuntGuide) {
    problems.push(`must explain how to hunt gold and include "${huntPhrase}"`);
  }

  return problems;
}

export function findDuplicatePost(draft, existingPosts = []) {
  const normTitle = normalizeTitle(draft.title);
  const normSubtitle = normalizeTitle(draft.subtitle);
  const draftTokens = titleTokens(draft.title);

  for (const post of existingPosts) {
    const existingTitle = normalizeTitle(post.title);
    if (!existingTitle) continue;
    if (existingTitle === normTitle) return post.title;
    if (normSubtitle && normalizeTitle(post.subtitle) === normSubtitle) return post.title;

    const existingTokens = titleTokens(post.title);
    if (draftTokens.size >= 3 && existingTokens.size >= 3) {
      let overlap = 0;
      for (const token of draftTokens) {
        if (existingTokens.has(token)) overlap += 1;
      }
      const similarity = overlap / Math.min(draftTokens.size, existingTokens.size);
      if (similarity >= 0.75) return post.title;
    }
  }
  return null;
}

function titleTokens(title) {
  const stop = new Set(["gold", "hunter", "guide", "how", "to", "the", "and", "in", "for", "with", "your", "app"]);
  return new Set(
    normalizeTitle(title)
      .split(/\s+/)
      .filter((word) => word.length > 1 && !stop.has(word))
  );
}

export function normalizeTitle(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function articleHtml(draft) {
  const rawValue = draft.html || draft.content || "";
  const raw = (Array.isArray(rawValue) ? rawValue.join("\n") : String(rawValue))
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/```html|```/gi, "")
    .trim();
  if (/<h2[\s>]/i.test(raw)) return raw;

  const blocks = raw
    .replace(/<[^>]+>/g, "\n")
    .split(/\n+/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (!blocks.length) return "";

  let html = `<p>${escapeHtml(blocks[0])}</p>`;
  blocks.slice(1).forEach((part, index) => {
    html += index % 2 === 0
      ? `<h2>${escapeHtml(part.slice(0, 80))}</h2>`
      : `<p>${escapeHtml(part)}</p>`;
  });
  if ((html.match(/<h2[\s>]/gi) || []).length < 2) {
    html += `<h2>Key Takeaway</h2><p>${escapeHtml(blocks[blocks.length - 1])}</p>`;
  }
  return html;
}

function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function mergeKeywords(saved, incoming, today) {
  const byTerm = new Map(saved.map((item) => [normalizeTitle(item.term), item]));
  const addedTerms = [];

  for (const item of incoming) {
    const term = String(item.term || "").replace(/\s+/g, " ").trim();
    const key = normalizeTitle(term);
    if (!term || key.split(" ").length < 2 || byTerm.has(key) || OFF_TOPIC_PATTERN.test(term)) continue;
    const cluster = CLUSTER_SET.has(item.cluster) ? item.cluster : "jeeto";
    byTerm.set(key, {
      term,
      cluster,
      reason: String(item.reason || "").slice(0, 180),
      addedOn: item.addedOn || today
    });
    addedTerms.push(term);
  }

  return { keywords: [...byTerm.values()], added: addedTerms.length, addedTerms };
}

function postBlock(posts) {
  if (!posts.length) return "None yet.";
  return posts
    .slice(-20)
    .map((post) => (post.subtitle ? `- ${post.title} — ${post.subtitle}` : `- ${post.title}`))
    .join("\n");
}
