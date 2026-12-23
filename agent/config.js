import dotenv from "dotenv";

dotenv.config();

export const SUPPORTED_LANGUAGES = [
  {
    code: "en",
    name: "English",
    script: "Latin",
    huntPhrase: "how to hunt gold",
    brandTerms: "Gold Hunter, Khelo Jeeto, Scan & Win, Arrow Puzzle, Gold Win, Prize, Cash Out"
  },
  {
    code: "ur",
    name: "Urdu",
    script: "Urdu (Arabic/Nastaliq script)",
    huntPhrase: "گولڈ ہنٹ کیسے کریں",
    brandTerms: "کھیلو جیتو، گولڈ ہنٹر، اسکین اینڈ وِن، ایرو پزل، انعام، کیش آؤٹ، Gold Hunter"
  },
  {
    code: "hi",
    name: "Hindi",
    script: "Devanagari",
    huntPhrase: "गोल्ड हंट कैसे करें",
    brandTerms: "खेलो जीतो, गोल्ड हंटर, स्कैन एंड विन, ऐरो पज़ल, इनाम, कैश आउट, Gold Hunter"
  },
  {
    code: "ta",
    name: "Tamil",
    script: "Tamil",
    huntPhrase: "தங்கம் வேட்டையாடுவது எப்படி",
    brandTerms: "கோல்ட் ஹண்டர், ஸ்கேன் செய்து வெல்லுங்கள், புதிர் விளையாட்டு, பரிசு, பணம் எடுப்பு, Gold Hunter"
  },
  {
    code: "gu",
    name: "Gujarati",
    script: "Gujarati",
    huntPhrase: "ગોલ્ડ હંટ કેવી રીતે કરવું",
    brandTerms: "રમો જીતો, ગોલ્ડ હંટર, સ્કેન એન્ડ વિન, એરો પઝલ, ઈનામ, કેશ આઉટ, Gold Hunter"
  },
  {
    code: "pa",
    name: "Punjabi",
    script: "Gurmukhi",
    huntPhrase: "ਗੋਲਡ ਹੰਟ ਕਿਵੇਂ ਕਰੀਏ",
    brandTerms: "ਖੇਡੋ ਜਿੱਤੋ, ਗੋਲਡ ਹੰਟਰ, ਸਕੈਨ ਤੇ ਜਿੱਤੋ, ਐਰੋ ਪਜ਼ਲ, ਇਨਾਮ, ਕੈਸ਼ ਆਊਟ, Gold Hunter"
  },
  {
    code: "bn",
    name: "Bengali",
    script: "Bengali",
    huntPhrase: "গোল্ড হান্ট কীভাবে করবেন",
    brandTerms: "খেলো জেতো, গোল্ড হান্টার, স্ক্যান অ্যান্ড উইন, অ্যারো পাজল, পুরস্কার, ক্যাশ আউট, Gold Hunter"
  },
  {
    code: "ar",
    name: "Arabic",
    script: "Arabic script",
    huntPhrase: "كيفية البحث عن الذهب",
    brandTerms: "العب واربح، صائد الذهب، امسح واربح، ألغاز الأسهم، جائزة، سحب الأرباح، Gold Hunter"
  }
];

export function loadConfig() {
  const port = process.env.PORT || 5000;
  const startHour = integer("POST_START_HOUR", 9, 0, 23);
  const endHour = integer("POST_END_HOUR", 23, 0, 23);
  if (endHour < startHour) {
    throw new Error("POST_END_HOUR must be the same hour as POST_START_HOUR or later");
  }

  // BLOGS_PER_DAY is per language. With the 8 languages below, 1 means 8 posts a day.
  const blogsPerDay = integer("BLOGS_PER_DAY", 1, 1, 12);
  const languages = SUPPORTED_LANGUAGES;

  // One draft call per language, plus the daily keyword refresh and a little slack.
  // Nothing the agent does can push past this number in a single day.
  const defaultCap = blogsPerDay * languages.length + 4;

  return {
    apiBase: (process.env.AGENT_API_BASE || `http://127.0.0.1:${port}`).replace(/\/$/, ""),
    timezone: process.env.AGENT_TIMEZONE || "Asia/Karachi",
    blogsPerDay,
    startHour,
    endHour,
    languages,
    maxApiCallsPerDay: integer("MAX_GEMINI_CALLS_PER_DAY", defaultCap, 1, 500),
    // Set RUN_AGENT=false on any process that must serve the API without posting
    // (a second instance, `npm run dev`, a one-off script).
    runAgent: String(process.env.RUN_AGENT ?? "true").trim().toLowerCase() !== "false",
    apiKey: (process.env.GEMINI_API_KEY || "").trim(),
    geminiBaseUrl: (process.env.GEMINI_BASE_URL || "http://86.48.3.185:3001/v1").replace(/\/$/, ""),
    model: (process.env.GEMINI_MODEL || "gemini-2.5-flash").trim()
  };
}

export function calendarDate(timeZone, date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

export function displayDate(timeZone, date = new Date()) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    year: "numeric"
  }).format(date);
}

export function clockInZone(timeZone, date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value])
  );
  let hour = Number(parts.hour);
  if (hour === 24) hour = 0;
  return { hour, minute: Number(parts.minute) };
}

export function daySlots(count, startHour) {
  const slot = clockLabel(startHour * 60);
  return Array.from({ length: count }, () => slot);
}

export function slotIsDue(slot, clock) {
  const [hour, minute] = slot.split(":").map(Number);
  return clock.hour > hour || (clock.hour === hour && clock.minute >= minute);
}

/**
 * The daily round may only start inside this window. The lower bound stops the
 * agent posting the moment the server boots at 3am; the upper bound stops a late
 * restart from starting a fresh round at midnight.
 */
export function withinPostingWindow(clock, startHour, endHour) {
  return clock.hour >= startHour && clock.hour <= endHour;
}

/**
 * A number that advances by one each calendar day, used to rotate the topic
 * cluster, image and category so consecutive days do not look alike.
 */
export function dayIndex(day) {
  const parsed = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(parsed)) return 0;
  return Math.floor(parsed / 86400000);
}

function clockLabel(totalMinutes) {
  const hour = Math.floor(totalMinutes / 60);
  const minute = totalMinutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function integer(name, fallback, min, max) {
  const raw = process.env[name];
  const value = raw === undefined || raw.trim() === "" ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}
