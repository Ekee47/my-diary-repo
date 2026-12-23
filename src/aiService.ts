// src/aiService.ts - runs fully in the browser. No API keys; diary text never leaves the device.
export interface DiaryEntry { id: string; date: string; title: string; bodyHtml: string; aiSearchIndex?: string; }

import { keywordSearch, sentences } from "./diarySearch";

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
  if (!adapter || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) return null;
  const quant = adapter.features.has("shader-f16") ? "q4f16_1" : "q4f32_1";
  llm ??= import("@mlc-ai/web-llm").then((w) =>
    w.CreateMLCEngine(`Qwen2.5-3B-Instruct-${quant}-MLC`, { initProgressCallback: (p) => onProgress?.(p.text) }));
  llm.catch(() => (llm = null));
  return llm;
}

export async function smartAISearch(query: string, entries: DiaryEntry[], onProgress?: (msg: string) => void): Promise<string> {
  if (!query.trim()) return "Type a question above and I'll dig through your saved entries.";
  const docs = entries.map((x) => ({ date: x.date, text: `${x.title}. ${plain(x.bodyHtml)}` }));
  let hits = keywordSearch(query, docs);
  const exact = hits.length > 0;

  if (!exact) {
    // Meaning search only when no word matches, and only close matches.
    onProgress?.("Searching by meaning...");
    try {
      const q = await embed(`query: ${query}`);
      const scored: { date: string; line: string; score: number }[] = [];
      for (const d of docs) {
        const all = sentences(d.text);
        for (let i = 0; i < all.length; i += 2) {
          const line = all.slice(i, i + 2).join(" ").slice(0, 500);
          const v = await embed(`passage: ${line}`);
          scored.push({ date: d.date, line, score: v.reduce((sum, x, j) => sum + x * q[j], 0) });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      const best = scored[0]?.score ?? 0;
      for (const c of scored.filter((c) => c.score > 0.82 && c.score > best - 0.015).slice(0, 3)) {
        if (!hits.some((h) => h.date === c.date)) hits.push({ date: c.date, lines: [c.line] });
      }
    } catch (error) {
      console.error("Meaning search failed", error);
    }
  }
  if (!hits.length) return "Mujhe diary mein isse milta hua kuch nahi mila.";

  const found = hits.map((h) => `${readableDate(h.date)}\n${h.lines.slice(0, 3).join(" ").slice(0, 300)}`).join("\n\n");
  const heading = exact ? "Diary ki lines:" : "Exact word nahi mila, shayad yeh related ho:";
  const result = `${heading}\n\n${found}`;

  try {
    const engine = await getLLM(onProgress);
    if (engine) {
      onProgress?.(`${result}\n\nSummary ban rahi hai...`);
      const context = hits.map((h) => h.lines.join(" ")).join("\n").slice(0, 4000);
      const res = await engine.chat.completions.create({
        temperature: 0,
        max_tokens: 300,
        messages: [
          { role: "system", content: "Summarize what these diary lines say that answers the question. Reply in simple Hinglish (Roman script), 2-4 sentences. The writer is 'tum'. Use only facts written in the lines; keep who did or said what exactly as written. Do not guess, connect unrelated events, or add dates. If the lines do not answer it, reply only: NOT_FOUND" },
          { role: "user", content: `Diary lines:\n${context}\n\nQuestion: ${query}` },
        ],
      });
      const summary = (res.choices[0]?.message?.content || "").trim();
      if (summary && !summary.includes("NOT_FOUND")) return `AI summary (lines se check kar lena):\n${summary}\n\n${result}`;
    }
  } catch (error) {
    console.error("Local LLM failed", error);
  }
  return result;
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
