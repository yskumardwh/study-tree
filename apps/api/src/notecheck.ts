/**
 * Notes (13 Dec): the app's own check of "Exact" values, with no AI call.
 * Every exact value must appear word for word in the text the note was made from.
 * Small differences that are not about the words are ignored: letter case, spacing, curly vs straight quotes,
 * and the kind of dash. Anything else that doesn't match is left out of the note and shown as "not found".
 */
export function checkExact(values: string[], source: string): { kept: string[]; notFound: string[] } {
  const haystack = normalise(source);
  const kept: string[] = [];
  const notFound: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const value = raw.replace(/\s+/g, " ").trim();
    const key = normalise(value);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    (haystack.includes(key) ? kept : notFound).push(value);
  }
  return { kept, notFound };
}

function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
