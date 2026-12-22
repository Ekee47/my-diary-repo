// src/aiService.ts - runs fully in the browser. No API keys; diary text never leaves the device.
export interface DiaryEntry { id: string; date: string; title: string; bodyHtml: string; aiSearchIndex?: string; }

const EMBED_MODEL = "Xenova/multilingual-e5-small";

function plain(html: string): string {
  const spaced = html.replace(/<(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, " $&");
  return (new DOMParser().parseFromString(spaced, "text/html").body.textContent || "").replace(/\s+/g, " ").trim();
}

function readableDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

// ---- vector cache (per device) ----
let dbPromise: Promise<IDBDatabase> | null = null;
function db() {
  return (dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("diary-vectors", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("v");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}
async function cache(key: string, value?: number[]): Promise<number[] | undefined> {
  try {
    const store = (await db()).transaction("v", value ? "readwrite" : "readonly").objectStore("v");
    const req = value ? store.put(value, key) : store.get(key);
    return await new Promise((res) => { req.onsuccess = () => res(value ?? (req.result as number[])); req.onerror = () => res(value); });
  } catch { return value; }
}
async function hash(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

let embedder: Promise<any> | null = null;
async function embed(text: string): Promise<number[]> {
  const key = await hash(text);
  const hit = await cache(key);
  if (hit) return hit;
  embedder ??= import("@huggingface/transformers").then((t) => t.pipeline("feature-extraction", EMBED_MODEL, { dtype: "q8" }));
  embedder.catch(() => (embedder = null));
  const out = await (await embedder)(text, { pooling: "mean", normalize: true });
  return (await cache(key, Array.from(out.data as Float32Array)))!;
}

// ---- answer writer (needs WebGPU) ----
let llm: Promise<any> | null = null;
async function getLLM(onProgress?: (msg: string) => void) {
  const adapter = await (navigator as any).gpu?.requestAdapter();
  if (!adapter) return null;
  const size = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? "0.5B" : "1.5B";
  const quant = adapter.features.has("shader-f16") ? "q4f16_1" : "q4f32_1";
  llm ??= import("@mlc-ai/web-llm").then((w) =>
    w.CreateMLCEngine(`Qwen2.5-${size}-Instruct-${quant}-MLC`, { initProgressCallback: (p) => onProgress?.(p.text) }));
  llm.catch(() => (llm = null));
  return llm;
}

export async function smartAISearch(query: string, entries: DiaryEntry[], onProgress?: (msg: string) => void): Promise<string> {
  if (!query.trim()) return "Type a question above and I'll dig through your saved entries.";
  if (!entries.length) return "Your vault is empty - write a few entries first.";

  onProgress?.("Searching your entries (first time downloads the search model)...");
  const q = await embed(`query: ${query}`);
  const words = query.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
  const scored: { date: string; text: string; score: number }[] = [];
  for (const entry of entries) {
    const full = `${entry.title}. ${plain(entry.bodyHtml)}`;
    for (let i = 0; i < full.length; i += 500) {
      const text = full.slice(i, i + 600);
      const v = await embed(`passage: ${text}`);
      const meaning = v.reduce((sum, x, j) => sum + x * q[j], 0);
      const lower = text.toLowerCase();
      const keyword = words.filter((w) => lower.includes(w)).length / (words.length || 1);
      scored.push({ date: entry.date, text, score: meaning + 0.1 * keyword });
    }
  }
  const top = scored.sort((a, b) => b.score - a.score).slice(0, 6).sort((a, b) => a.date.localeCompare(b.date));
  const sources = top.map((c) => `- ${readableDate(c.date)}: "${c.text.slice(0, 140)}..."`).join("\n");

  try {
    const engine = await getLLM(onProgress);
    if (engine) {
      onProgress?.("Writing the answer...");
      const res = await engine.chat.completions.create({
        temperature: 0.3,
        max_tokens: 350,
        messages: [
          { role: "system", content: "You answer questions about the user's own diary, in the language of the question (usually Hinglish, Roman script). Use ONLY the excerpts, combine them when needed, and address the user as 'tum'. Mention when something happened with its excerpt number like [2]; never write dates yourself. If the answer is not there, say 'Mujhe diary mein yeh nahi mila'." },
          { role: "user", content: `${top.map((c, i) => `[${i + 1}] ${c.text}`).join("\n\n")}\n\nQuestion: ${query}` },
        ],
      });
      const answer = (res.choices[0]?.message?.content || "").replace(/\[(\d+)\]/g, (_: string, n: string) => (top[+n - 1] ? readableDate(top[+n - 1].date) : ""));
      if (answer.trim()) return `${answer.trim()}\n\nSources:\n${sources}`;
    }
  } catch (error) {
    console.error("Local LLM failed", error);
  }
  return `Is device par answer likhne wala AI nahi chal paaya. Sabse related entries:\n${sources}`;
}

/** Kept so existing save/backfill code works; search vectors are built on each device. */
export async function generateSearchIndex(entry: { title: string; bodyHtml: string }): Promise<string> {
  return `${entry.title}. ${plain(entry.bodyHtml)}`.slice(0, 500);
}

export async function generateAICustomQuestion(entries: DiaryEntry[]): Promise<string> {
  const questions = [
    "Aaj ka sabse yaadgaar moment kya tha?",
    "Aaj kis baat ne sabse zyada dimaag mein jagah li?",
    "Aaj aisa kya kiya jis par tumhe proud feel hua?",
    "Kal ke liye ek cheez jo tum alag karna chahoge?",
  ];
  return questions[(new Date().getDate() + entries.length) % questions.length];
}

export async function assessEntryEmotion(input: { title?: string; bodyHtml: string; date?: string }): Promise<string> {
  return quickHeuristicEmotion(`${input.title || ""} ${plain(input.bodyHtml)}`);
}

function quickHeuristicEmotion(text: string): string {
  const t = text.toLowerCase();
  const has = (...words: string[]) => words.some((w) => t.includes(w));

  if (has("broke up", "breakup", "break up", "she left", "he left", "heartbroken", "heart broken", "dumped"))
    return "Heartbroken and empty";
  if (has("so sad", "soo sad", "very sad", "udaas", "depressed", "crying", "rona", "tears"))
    return "Sad and heavy";
  if (has("angry", "furious", "gussa", "pissed", "rage", "hate"))
    return "Angry and tense";
  if (has("anxious", "anxiety", "panic", "nervous", "scared", "darr"))
    return "Anxious and on edge";
  if (has("lonely", "alone", "akela", "no one"))
    return "Lonely and quiet";
  if (has("excited", "can't wait", "cant wait", "yay", "amazing", "awesome", "best day"))
    return "Excited and buzzing";
  if (has("happy", "khush", "great day", "wonderful", "smiled", "smiling", "joyful"))
    return "Happy and light";
  if (has("tired", "exhausted", "drained", "burnt out", "thak gaya"))
    return "Drained and tired";
  if (has("grateful", "thankful", "blessed", "shukar"))
    return "Grateful and grounded";
  if (has("proud", "achieved", "accomplished", "finally did"))
    return "Proud and relieved";
  if (has("confused", "don't know", "dont know", "samajh nahi"))
    return "Confused and uncertain";
  if (has("missed", "miss her", "miss him", "missing"))
    return "Tender and missing them";
  return "Processing emotions";
}
