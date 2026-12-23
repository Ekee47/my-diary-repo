// Whole-word diary search: "rohit" never matches "ronit" or "romya".
export type Doc = { date: string; text: string };
export type Hit = { date: string; lines: string[] };

const STOP = new Set(("a an the of to in on at is was were are am be and or but it its this that my me i you he she they we his her about with for from did do does when what who whom where why how which tell told talk talked write wrote written story summary summarize summarise kab kya kyu kyun kaise kaun kisko kisne kiska kahan maine mene mai main mein me meri mera mere tum tumne tumhe aap apne ki ka ke ko se ne par pe hai hain tha thi the ho hua hui hue kiya kiye kar karo bata batao bataya batayi likha likhi likhe wala wali wale baare bare bar baar kuch koi aur ya bhi hi toh to na nahi nhi usne uske uski woh wo yeh ye ab jab tab phir fir diary entry date din").split(" "));

export const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
export const sentences = (s: string): string[] => s.split(/(?<=[.!?।\n])\s+/).map((x) => x.trim()).filter(Boolean);

export function keywordSearch(query: string, docs: Doc[]): Hit[] {
  const terms = [...new Set(words(query))].filter((w) => w.length > 1 && !STOP.has(w));
  const sets = docs.map((d) => new Set(words(d.text)));
  const weight = new Map(terms.map((t) => {
    const n = sets.filter((s) => s.has(t)).length;
    return [t, n ? Math.log(1 + docs.length / n) : 0];
  }));
  const scores = sets.map((s) => terms.reduce((sum, t) => sum + (s.has(t) ? weight.get(t)! : 0), 0));
  const best = Math.max(0, ...scores);
  if (!best) return [];
  const byDate = new Map<string, Set<string>>();
  docs.forEach((d, i) => {
    if (scores[i] < best * 0.7) return;
    const all = sentences(d.text);
    const keep = new Set<number>();
    all.forEach((line, j) => {
      if (words(line).some((w) => weight.get(w))) [j, j + 1].forEach((k) => k < all.length && keep.add(k));
    });
    const lines = byDate.get(d.date) ?? new Set<string>();
    [...keep].sort((a, b) => a - b).forEach((k) => lines.add(all[k]));
    byDate.set(d.date, lines);
  });
  return [...byDate].map(([date, l]) => ({ date, lines: [...l] })).sort((a, b) => a.date.localeCompare(b.date));
}
