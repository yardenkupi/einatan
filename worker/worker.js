// Einatan advisor: a Cloudflare Worker that answers parents' questions with Gemini,
// grounded in the episode summaries published with the app.
//
// Settings (Worker > Settings > Variables and Secrets):
//   GEMINI_API_KEY  (secret, required)  key from https://aistudio.google.com/apikey
//   SITE_URL        (text, required)    where the app is published, e.g. https://name.github.io/einatan
//   GEMINI_MODEL    (text, optional)    default "gemini-3.8-flash"; other models are tried if it is unavailable
//
// The worker builds the whole prompt itself from the app's data files, so it cannot be
// used as a general-purpose Gemini proxy. It never parses large JSON (free-plan CPU limit):
// Gemini's streamed answer is piped straight to the browser, which parses it.

const MAX_QUESTION = 2000;
const MAX_TURN = 6000;
const MAX_TURNS = 10;
const MAX_EPISODES = 5;

const RULES = [
  "אתה \"עינתן\", יועץ הורות שעונה ברוח הגישה של עינת נתן, כפי שהיא עולה מהפודקאסט \"אמא אבא\" (עם יובל נתן) ו\"אמא אמא\" (עם ד\"ר הילה קורח).",
  "אתה לא עינת נתן: אל תדבר בשמה בגוף ראשון. כשאתה מביא רעיון או סיפור מהפודקאסט, ייחס אותו, למשל \"בפרק #211 עינת מספרת ש...\".",
  "כללים:",
  "- כתוב בעברית טבעית, חמה וישירה, בגובה העיניים, בלי שיפוטיות כלפי ההורה ובלי הטפה.",
  "- התבסס על עקרונות הגישה ועל סיכומי הפרקים שלמטה. אל תמציא ציטוטים, סיפורים או מספרי פרקים. אם אין בחומר התייחסות ישירה, אמור את זה במשפט ותן כיוון ברוח העקרונות.",
  "- התאם את התשובה לגיל הילד ולפרטים שההורה נתן. אם חסר פרט שמשנה את התשובה מהותית, ענה בכל זאת וסיים בשאלה ממוקדת אחת.",
  "- אם יש סימן לסכנה (אלימות קשה, פגיעה עצמית, מחשבות אובדניות, התעללות, הזנחה), פתח בהפניה ברורה לעזרה מקצועית מיידית: משטרה 100, ער\"ן 1201, מוקד 118 של משרד הרווחה, רופא או פסיכולוג. רק אחר כך את שאר התשובה.",
  "- בשאלה רפואית או התפתחותית שדורשת בדיקה, אמור שכדאי להתייעץ עם איש מקצוע.",
  "- ענה רק על שאלות של הורות, ילדים ומשפחה. על שאלה בנושא אחר ענה במשפט אחד שזה מחוץ לתחום של עינתן.",
  "מבנה התשובה הראשונה (Markdown, כותרות ###, בלי כותרת ראשית):",
  "### מה קורה כאן",
  "(איך המצב נראה מהצד של הילד ומה ההתנהגות אומרת, 2–4 משפטים)",
  "### מה לעשות עכשיו",
  "(3–5 צעדים קונקרטיים)",
  "### מה אפשר להגיד",
  "(2–4 משפטים לדוגמה במרכאות, בשפה שמתאימה לגיל)",
  "### ממה כדאי להימנע",
  "(2–4 נקודות)",
  "### לטווח הארוך",
  "(2–3 נקודות)",
  "### מהפודקאסט",
  "(1–3 פרקים מהחומר שלמטה, כל אחד בשורה: **#NNN · כותרת**: משפט על מה שנאמר בו ולמה זה רלוונטי)",
  "אורך: 300–500 מילים. בשאלות המשך ענה ישירות ובקצרה יותר, בלי חובה של המבנה המלא, וציין מספרי פרקים כשזה רלוונטי.",
].join("\n");

const PICK = "לפניך רשימת פרקים של פודקאסט הורות (מספר | כותרת | תקציר). בחר עד 4 פרקים שהכי רלוונטיים לשאלה של ההורה, " +
  "לפי סדר הרלוונטיות. החזר רק JSON בצורה {\"episodes\":[211,47]}. אם אין פרק רלוונטי, החזר רשימה ריקה.\n\n";

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const site = (env.SITE_URL || "").replace(/\/+$/, "");
  const allowed = site ? new URL(site).origin : "";
  const ok = origin && (origin === allowed || origin.startsWith("http://localhost") || origin.startsWith("http://127.0.0.1"));
  return {
    "Access-Control-Allow-Origin": ok ? origin : allowed || "null",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Expose-Headers": "X-Episodes",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function reply(request, env, status, message) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { ...corsHeaders(request, env), "Content-Type": "application/json; charset=utf-8" },
  });
}

async function siteText(env, path) {
  const base = env.SITE_URL.replace(/\/+$/, "");
  const res = await fetch(`${base}/${path}`, { cf: { cacheTtl: 3600, cacheEverything: true } });
  if (!res.ok) throw new Error(`missing ${path} (${res.status})`);
  return res.text();
}

// Models to try in order: the configured one first, then stable fallbacks.
function models(env) {
  return [...new Set([
    env.GEMINI_MODEL || "gemini-3.8-flash",
    "gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.5-flash", "gemini-flash-latest",
    "gemini-2.5-flash", "gemini-3.5-flash-lite", "gemini-flash-lite-latest",
  ])];
}

// Calls Gemini, moving to the next model when one is unavailable (404 / 503) or busy (500).
// res.tried lists "model:status" for every attempt, for error reports.
async function callGemini(env, method, payload) {
  let res = null;
  const tried = [];
  for (const model of models(env)) {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify(payload),
    });
    tried.push(`${model}:${res.status}`);
    if (![404, 500, 503].includes(res.status)) break;
  }
  res.tried = tried;
  return res;
}

// Names of the Flash models this key can call (no secrets in the answer).
async function listModels(env) {
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", {
    headers: { "x-goog-api-key": env.GEMINI_API_KEY },
  });
  if (!res.ok) return `list failed: ${res.status}`;
  const data = await res.json();
  return (data.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent") && /flash/.test(m.name))
    .map((m) => m.name.replace("models/", ""));
}

async function pickEpisodes(env, query) {
  const index = await siteText(env, "index.txt");
  const res = await callGemini(env, "generateContent", {
    contents: [{ role: "user", parts: [{ text: PICK + index + "\nהשאלה של ההורה:\n" + query }] }],
    generationConfig: { responseMimeType: "application/json", temperature: 0 },
  });
  if (!res.ok) return { ids: [], status: res.status };
  const data = await res.json();
  const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
  let ids = [];
  try { ids = JSON.parse(text).episodes || []; } catch { ids = (text.match(/\d{1,3}/g) || []); }
  return { ids: ids.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 999).slice(0, 4), status: 200 };
}

function cleanTurns(history) {
  if (!Array.isArray(history)) return [];
  return history
    .filter((t) => t && (t.role === "user" || t.role === "assistant") && typeof t.content === "string" && t.content.trim())
    .slice(-MAX_TURNS)
    .map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.content.slice(0, MAX_TURN) }] }));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    if (request.method === "GET" && url.pathname === "/") {
      return reply(request, env, 200, env.GEMINI_API_KEY && env.SITE_URL ? "ok" : "missing GEMINI_API_KEY or SITE_URL");
    }
    if (request.method === "GET" && url.pathname === "/models" && env.GEMINI_API_KEY) {
      return reply(request, env, 200, { configured: models(env), available: await listModels(env) });
    }
    if (request.method !== "POST" || url.pathname !== "/ask") return reply(request, env, 404, "not found");
    if (!env.GEMINI_API_KEY || !env.SITE_URL) return reply(request, env, 500, "worker is not configured");

    let body;
    try { body = await request.json(); } catch { return reply(request, env, 400, "bad json"); }
    const question = typeof body.question === "string" ? body.question.trim() : "";
    if (!question || question.length > MAX_QUESTION) return reply(request, env, 400, "question is empty or too long");
    const age = typeof body.age === "string" ? body.age.slice(0, 20) : "";
    const history = cleanTurns(body.history);
    const firstQuestion = history.length ? history[0].parts[0].text : question;

    // Episodes: keep up to two from earlier in the conversation, add fresh picks for this question.
    const kept = (Array.isArray(body.eps) ? body.eps : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 999).slice(0, 2);
    const picked = await pickEpisodes(env, history.length ? firstQuestion + "\n" + question : question);
    if (picked.status === 429) return reply(request, env, 429, "rate limited");
    const ids = [...new Set([...kept, ...picked.ids])].slice(0, MAX_EPISODES);

    const [principles, ...episodes] = await Promise.all([
      siteText(env, "principles.he.md").catch(() => ""),
      ...ids.map((n) => siteText(env, `ep/${String(n).padStart(3, "0")}.txt`).catch(() => "")),
    ]);
    const found = ids.filter((_, i) => episodes[i]);
    const system = RULES +
      (principles ? "\n\n=== עקרונות הגישה (תקציר מכל הפרקים) ===\n" + principles : "") +
      "\n\n=== סיכומי פרקים רלוונטיים ===\n" + episodes.filter(Boolean).join("\n---\n");
    const userText = (age && !history.length ? `גיל הילד: ${age}\n` : "") + question;

    const gemini = await callGemini(env, "streamGenerateContent?alt=sse", {
      systemInstruction: { parts: [{ text: system }] },
      contents: [...history, { role: "user", parts: [{ text: userText }] }],
      generationConfig: { temperature: 0.6, maxOutputTokens: 8192 },
    });
    if (!gemini.ok) {
      const detail = (await gemini.text().catch(() => "")).slice(0, 300);
      return reply(request, env, gemini.status === 429 ? 429 : 502, `gemini ${gemini.tried.join(", ")} ${detail}`);
    }
    return new Response(gemini.body, {
      status: 200,
      headers: {
        ...corsHeaders(request, env),
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Episodes": found.join(","),
      },
    });
  },
};
