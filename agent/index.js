import path from "node:path";
import { fileURLToPath } from "node:url";
import cron from "node-cron";
import { loadConfig } from "./config.js";
import { runDue } from "./run.js";

const once = process.argv.includes("--once");
const direct = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (direct && once) {
  try {
    await runDue({ ignoreClock: true });
    process.exit(0);
  } catch (error) {
    console.error(`[gemini-agent] ${error.message}`);
    process.exit(1);
  }
}

if (direct) startAgent();

export function startAgent() {
  const config = loadConfig();

  if (!config.runAgent) {
    console.log("[gemini-agent] RUN_AGENT=false — this process serves the API only and will not post.");
    return;
  }

  if (!config.apiKey) {
    console.error("[gemini-agent] Add GEMINI_API_KEY to .env. The API will keep running.");
    return;
  }

  let running = false;
  // Only for errors that escape runDue entirely — a disk or config fault, not a
  // Gemini failure. Everything Gemini-related is already recorded on disk, so this
  // never guards a paid call; it just stops a broken install logging every minute.
  let retryAt = 0;

  cron.schedule("* * * * *", () => {
    tick();
  }, { timezone: config.timezone });

  console.log(
    `[gemini-agent] ${config.blogsPerDay} post/day per language × ${config.languages.length} languages ` +
    `= ${config.blogsPerDay * config.languages.length} posts/day, one attempt each. ` +
    `Window ${pad(config.startHour)}:00–${pad(config.endHour)}:59 ${config.timezone}. ` +
    `Hard cap ${config.maxApiCallsPerDay} Gemini calls/day. Model ${config.model}.`
  );
  tick();

  async function tick() {
    if (running || Date.now() < retryAt) return;
    running = true;
    try {
      await runDue();
      retryAt = 0;
    } catch (error) {
      retryAt = Date.now() + 15 * 60 * 1000;
      console.error(`[gemini-agent] Unexpected failure: ${error.message} Next check in 15 minutes.`);
    } finally {
      running = false;
    }
  }
}

function pad(value) {
  return String(value).padStart(2, "0");
}
