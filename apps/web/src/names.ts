import type { Thread } from "@study-tree/contracts";

/**
 * Branch names (11 Dec): a short automatic name like "explain" says little on its own, so it is shown with the words
 * it came from: "embeddings: explain". Only on screen: the saved name is unchanged, and a name you typed is shown as it is.
 */
export function branchName(t: Thread): string {
  const quote = t.anchor?.quote.replace(/\s+/g, " ").trim();
  if (t.titleSource !== "auto" || !quote || t.title === "New branch") return t.title;
  if (t.title.toLowerCase().includes(quote.slice(0, 24).toLowerCase())) return t.title;
  // "explain", "what about this": a longer question names itself.
  if (t.title.trim().split(/\s+/).length > 3) return t.title;
  const short = quote.length > 32 ? `${quote.slice(0, 30).trimEnd()}…` : quote;
  return `${short}: ${t.title}`;
}
