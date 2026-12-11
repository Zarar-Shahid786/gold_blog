import path from "node:path";
import { fileURLToPath } from "node:url";
import cron from "node-cron";
import { calendarDate, daySlots, loadConfig } from "./config.js";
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
  if (!config.apiKey) {
    console.error("[gemini-agent] Add GEMINI_API_KEY to .env. The API will keep running.");
    return;
  }

  const slots = daySlots(config.blogsPerDay, config.startHour, config.endHour);
  let running = false;
  let retryAt = 0;
  let completedRoundDate = "";

  const task = cron.schedule("* * * * *", () => {
    tick();
  }, { timezone: config.timezone });

  console.log(
    `[gemini-agent] ${config.blogsPerDay} blog(s) per language/day (${config.languages.length} languages) at ${slots[0]} (${config.timezone}). Model ${config.model}. Gateway ${config.geminiBaseUrl}.`
  );
  tick();

  async function tick() {
    const today = calendarDate(config.timezone);
    if (running || completedRoundDate === today || Date.now() < retryAt) return;
    running = true;
    try {
      const result = await runDue();
      retryAt = 0;
      if (!result?.skipped || result?.alreadyDone) {
        completedRoundDate = today;
      }
    } catch (error) {
      if (error.fatal || error.status === 401 || error.status === 403) {
        console.error(`[gemini-agent] ${error.message} Agent paused; the API will keep running.`);
        task.stop();
        return;
      }
      const cooldownMs = error.status === 429 ? 6 * 60 * 60 * 1000 : 15 * 60 * 1000;
      retryAt = Date.now() + cooldownMs;
      const mins = Math.round(cooldownMs / 60000);
      console.error(`[gemini-agent] ${error.message} Next retry in ${mins} minute(s).`);
    } finally {
      running = false;
    }
  }
}
