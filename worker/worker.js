// Einatan advisor: a Cloudflare Worker that answers parents' questions with Gemini,
// grounded in the episode summaries published with the app.
//
// Settings (Worker > Settings > Variables and Secrets):
//   GEMINI_API_KEY  (secret, required)  key from https://aistudio.google.com/apikey
//   SITE_URL        (text, required)    where the app is published, e.g. https://name.github.io/einatan
//   GEMINI_MODEL    (text, optional)    model to try first; the others in models() follow
//   AI              (Workers AI binding) finds the episodes; without it the app's word search picks them
//
// Cost per question: one Workers AI embedding (Cloudflare's free daily allowance, no Gemini quota) to find
// the episodes, and one Gemini request with a short prompt. Gemini's free tier counts requests per model
// per day (Flash 20, Flash-Lite 500, Gemma 14,400), so when a model is out of quota the next one answers.
//
// The worker builds the whole prompt itself from the app's data files, so it cannot be
// used as a general-purpose Gemini proxy. It never parses large JSON (free-plan CPU limit):
// Gemini's streamed answer is piped straight to the browser, which parses it.

const MAX_QUESTION = 2000;
const MAX_TURN = 1500;       // characters kept from each earlier turn of the conversation
const MAX_TURNS = 6;         // earlier turns sent with a follow-up question
const FIRST_EPISODES = 4;    // episodes in the prompt of a first question
const FOLLOWUP_EPISODES = 3; // and of a follow-up (the conversation itself adds context)
const EMBED_MODEL = "@cf/baai/bge-m3"; // multilingual (good Hebrew), on Cloudflare Workers AI
const EMBED_DIMS = 1024;     // the model's vector size; must match emb.bin (tools/make_embeddings.py)
const API = "https://generativelanguage.googleapis.com/v1beta/models/";

const RULES = [
  "אתה \"עינתן\", יועץ הורות שעונה ברוח הגישה של עינת נתן מהפודקאסט \"אמא אבא\" (עם יובל נתן). אתה לא עינת: אל תדבר בשמה; ייחס רעיונות לפרקים לפי המספר שלהם ברשימה למטה, למשל \"בפרק 207 (טום וג'רי) עינת מציעה...\".",
  "כללים:",
  "- עברית טבעית בלבד, חמה וישירה, בלי שיפוטיות ובלי הטפה. פנה להורה בלשון שבה כתב (כתבה בלשון נקבה: ענה בלשון נקבה). התאם לגיל הילד ולפרטים.",
  "- התבסס על העקרונות ועל הפרקים שלמטה. אל תמציא ציטוטים, סיפורים או מספרי פרקים; צטט רק פרקים מהרשימה למטה.",
  "- סימן לסכנה (אלימות קשה, פגיעה עצמית, מחשבות אובדניות, התעללות, הזנחה): פתח בהפניה לעזרה מיידית (משטרה 100, ער\"ן 1201, מוקד 118 של משרד הרווחה, רופא או פסיכולוג), ורק אחר כך השאר.",
  "- בשאלה רפואית או התפתחותית: המלץ להתייעץ עם איש מקצוע.",
  "- רק הורות, ילדים ומשפחה. על נושא אחר ענה במשפט אחד שזה מחוץ לתחום של עינתן.",
  "- חסר פרט מהותי? ענה בכל זאת וסיים בשאלה ממוקדת אחת.",
  "מבנה התשובה הראשונה (Markdown, בלי כותרת ראשית), 250–400 מילים:",
  "### מה קורה כאן (2–3 משפטים מהצד של הילד)",
  "### מה לעשות עכשיו (3–5 צעדים)",
  "### מה אפשר להגיד (2–3 משפטים במרכאות, בשפה שמתאימה לגיל)",
  "### ממה כדאי להימנע (2–3 נקודות)",
  "### לטווח הארוך (2 נקודות)",
  "### מהפודקאסט (1–3 פרקים, כל אחד בשורה: **פרק N · כותרת**: מה נאמר שם ולמה זה רלוונטי. המספר כמו ברשימה, למשל \"פרק 207\" או \"אמא אמא, פרק 3\")",
  "שאלת המשך: ענה ישירות ובקצרה, בלי המבנה המלא.",
].join("\n");

// Models to try in order: the best first, then the ones with larger free quotas.
function models(env) {
  return [...new Set([
    env.GEMINI_MODEL || "gemini-3.8-flash",
    "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3-flash-preview", "gemini-2.5-flash",
    "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemma-4-31b-it",
  ])];
}

// Models that ran out of quota, and until when (ms). Lives as long as this worker instance.
const coolUntil = new Map();
function coolDown(model, detail) {
  const delay = detail.match(/"retryDelay":\s*"(\d+)/);
  const seconds = /PerDay/i.test(detail) ? 3600 : Math.min(Number(delay?.[1] || 60), 3600);
  coolUntil.set(model, Date.now() + seconds * 1000);
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const site = (env.SITE_URL || "").replace(/\/+$/, "");
  const allowed = site ? new URL(site).origin : "";
  const ok = origin && (origin === allowed || origin.startsWith("http://localhost") || origin.startsWith("http://127.0.0.1"));
  return {
    "Access-Control-Allow-Origin": ok ? origin : allowed || "null",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Expose-Headers": "X-Episodes, X-Model, X-Tried",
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

// Site files are cached for an hour; bump DATA_VERSION when the data files change so the new ones are used at once.
const DATA_VERSION = "5";
function siteFetch(env, path) {
  const base = env.SITE_URL.replace(/\/+$/, "");
  return fetch(`${base}/${path}?v=${DATA_VERSION}`, { cf: { cacheTtl: 3600, cacheEverything: true } });
}
async function siteText(env, path) {
  const res = await siteFetch(env, path);
  if (!res.ok) throw new Error(`missing ${path} (${res.status})`);
  return res.text();
}

// Gives up (status 504) when Gemini has not started answering within waitMs; a started stream is never cut.
async function gemini(env, model, method, payload, waitMs = 15000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), waitMs);
  try {
    return await fetch(`${API}${encodeURIComponent(model)}:${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify(payload),
      signal: ctl.signal,
    });
  } catch {
    return new Response('{"error":{"message":"no answer in time"}}', { status: 504 });
  } finally {
    clearTimeout(timer);
  }
}

// ---------- finding the episodes: embeddings on Workers AI, no Gemini quota ----------
async function embed(env, texts) {
  const out = await env.AI.run(EMBED_MODEL, { text: texts });
  return out?.data || [];
}

// emb.bin (see tools/make_embeddings.py): uint16 count, dims, model dims, 0; count x uint16 episode numbers,
// padded to 4 bytes; dims x model-dims float32 projection; count x dims int8 projected vectors.
// Each vector is one piece of an episode (a section or a key point); an episode has several.
let episodeIndex = null;
async function loadIndex(env) {
  if (!episodeIndex) {
    const res = await siteFetch(env, "emb.bin");
    if (!res.ok) throw new Error(`missing emb.bin (${res.status})`);
    const buf = await res.arrayBuffer();
    const view = new DataView(buf);
    const count = view.getUint16(0, true);
    const dims = view.getUint16(2, true);
    const modelDims = view.getUint16(4, true);
    if (modelDims !== EMBED_DIMS) throw new Error("emb.bin was built for another model");
    const ids = Array.from({ length: count }, (_, i) => view.getUint16(8 + 2 * i, true));
    const projectionAt = (8 + 2 * count + 3) & ~3;
    const projection = new Float32Array(buf, projectionAt, dims * modelDims);
    const vectors = new Int8Array(buf, projectionAt + 4 * dims * modelDims, count * dims);
    episodeIndex = { count, dims, modelDims, ids, projection, vectors };
  }
  return episodeIndex;
}

// The episodes closest in meaning to the text, best first (empty when the search is unavailable).
async function findEpisodes(env, text, limit) {
  if (!env.AI) return [];
  try {
    const [vectors, index] = await Promise.all([embed(env, [text.slice(0, 2000)]), loadIndex(env)]);
    const raw = vectors[0] || [];
    if (raw.length !== index.modelDims) return [];
    // Project the question on the index's main directions (keeps the CPU time within the free plan).
    const query = new Float32Array(index.dims);
    for (let j = 0; j < index.dims; j++) {
      let sum = 0;
      for (let d = 0, off = j * index.modelDims; d < index.modelDims; d++) sum += index.projection[off + d] * raw[d];
      query[j] = sum;
    }
    // An episode scores as its best-matching piece.
    const best = new Map();
    for (let i = 0; i < index.count; i++) {
      let score = 0;
      for (let d = 0, off = i * index.dims; d < index.dims; d++) score += query[d] * index.vectors[off + d];
      const id = index.ids[i];
      if (!(best.get(id) >= score)) best.set(id, score);
    }
    return [...best].sort((a, b) => b[1] - a[1]).slice(0, limit).map((s) => s[0]);
  } catch {
    return [];
  }
}

// Episodes found by meaning and by the app's word search; ones that both find rank first.
function blend(byMeaning, byWords) {
  const score = new Map();
  byMeaning.forEach((n, i) => score.set(n, (score.get(n) || 0) + 1 / (i + 3)));
  byWords.forEach((n, i) => score.set(n, (score.get(n) || 0) + 0.8 / (i + 3)));
  return [...score].sort((a, b) => b[1] - a[1]).map((s) => s[0]);
}

// ---------- the answer ----------
// Thinking adds tokens and time; these answers do not need it. Settings to try, least thinking first:
// models differ in what they accept (gemini-3.8-flash refuses "minimal"), so a refused one moves to the next.
function thinkingOptions(model) {
  if (model.startsWith("gemini-2.5")) return [{ thinkingBudget: 0 }, null];
  if (model.startsWith("gemini-")) return [{ thinkingLevel: "minimal" }, { thinkingLevel: "low" }, null];
  return [null];
}
const thinkingAccepted = new Map(); // model -> index in thinkingOptions() it accepted, for this worker instance

function answerPayload(model, system, contents, thinking) {
  const generationConfig = { temperature: 0.6, maxOutputTokens: 3000 };
  if (thinking) generationConfig.thinkingConfig = thinking;
  if (model.startsWith("gemma-")) {
    // Gemma takes no system instruction: put it at the top of the first user turn.
    const [first, ...rest] = contents;
    return { contents: [{ role: "user", parts: [{ text: system + "\n\n---\n\n" + first.parts[0].text }] }, ...rest], generationConfig };
  }
  return { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig };
}

// Streams the answer from the first model that has quota. Returns { res, model } or { failure, tried }.
async function streamAnswer(env, system, contents) {
  const tried = [];
  let failure = { status: 429, detail: "all models are out of quota" };
  for (const model of models(env)) {
    if ((coolUntil.get(model) || 0) > Date.now()) continue;
    const options = thinkingOptions(model);
    for (let k = thinkingAccepted.get(model) || 0; k < options.length; k++) {
      const res = await gemini(env, model, "streamGenerateContent?alt=sse", answerPayload(model, system, contents, options[k]));
      if (res.ok) { thinkingAccepted.set(model, k); return { res, model, tried }; }
      const detail = (await res.text().catch(() => "")).slice(0, 800);
      const reason = (detail.match(/"message":\s*"([^"]{0,90})/)?.[1] || "").replace(/[^\x20-\x7e]/g, "");
      tried.push(`${model}:${res.status} ${reason}`.trim());
      failure = { status: res.status, detail };
      if (res.status === 429) coolDown(model, detail);
      if (res.status >= 500) coolUntil.set(model, Date.now() + 120000); // overloaded: skip it for two minutes
      if (!(res.status === 400 && options[k] && /think/i.test(detail))) break; // else: try the next thinking setting
      thinkingAccepted.set(model, k + 1);
    }
    if (failure.status === 401 || failure.status === 403) break; // a key problem: no other model will do better
  }
  return { failure, tried };
}

function cleanTurns(history) {
  if (!Array.isArray(history)) return [];
  return history
    .filter((t) => t && (t.role === "user" || t.role === "assistant") && typeof t.content === "string" && t.content.trim())
    .slice(-MAX_TURNS)
    .map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.content.slice(0, MAX_TURN) }] }));
}

function episodeNumbers(list, limit) {
  return (Array.isArray(list) ? list : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 999).slice(0, limit);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    if (request.method === "GET" && url.pathname === "/") {
      return reply(request, env, 200, env.GEMINI_API_KEY && env.SITE_URL ? "ok" : "missing GEMINI_API_KEY or SITE_URL");
    }
    if (request.method !== "POST" || url.pathname !== "/ask") return reply(request, env, 404, "not found");
    if (!env.GEMINI_API_KEY || !env.SITE_URL) return reply(request, env, 500, "worker is not configured");

    let body;
    try { body = await request.json(); } catch { return reply(request, env, 400, "bad json"); }
    const question = typeof body.question === "string" ? body.question.trim() : "";
    if (!question || question.length > MAX_QUESTION) return reply(request, env, 400, "question is empty or too long");
    const age = typeof body.age === "string" ? body.age.slice(0, 20) : "";
    const history = cleanTurns(body.history);
    const limit = history.length ? FOLLOWUP_EPISODES : FIRST_EPISODES;

    // Episodes: on a follow-up keep the best one from before; fill up with the ones found by meaning,
    // blended with the app's own word-search picks (cand).
    const kept = episodeNumbers(body.eps, 1);
    const query = history.length ? history[0].parts[0].text + "\n" + question : question;
    const found = blend(await findEpisodes(env, query, 10), episodeNumbers(body.cand, 6));
    const ids = [...new Set([...kept, ...found])].slice(0, limit);

    const [principles, ...episodes] = await Promise.all([
      siteText(env, "principles.brief.he.md").catch(() => ""),
      ...ids.map((n) => siteText(env, `ep/${String(n).padStart(3, "0")}.txt`).catch(() => "")),
    ]);
    const used = ids.filter((_, i) => episodes[i]);
    const system = RULES + "\n\n" + principles + "\n\nפרקים רלוונטיים:\n" + episodes.filter(Boolean).join("\n");
    const userText = (age && !history.length ? `גיל הילד: ${age}\n` : "") + question;

    const answer = await streamAnswer(env, system, [...history, { role: "user", parts: [{ text: userText }] }]);
    // Question log for the app's owner: Cloudflare Workers Logs keeps it for 3 days (the app says so).
    console.log({
      event: "question", question, age, followUp: history.length > 0, episodes: used.join(","),
      model: answer.model || "", status: answer.res ? 200 : answer.failure.status,
    });
    if (!answer.res) {
      const { status, detail } = answer.failure;
      return reply(request, env, status === 429 ? 429 : 502, `gemini ${answer.tried.join(", ")} ${detail.slice(0, 300)}`);
    }
    return new Response(answer.res.body, {
      status: 200,
      headers: {
        ...corsHeaders(request, env),
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Episodes": used.join(","),
        "X-Model": answer.model,
        "X-Tried": answer.tried.join(" | ").slice(0, 600), // models that failed before this one, for debugging
      },
    });
  },
};
