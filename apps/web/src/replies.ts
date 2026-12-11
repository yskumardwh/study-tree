import type { Message } from "@study-tree/contracts";

/**
 * Short replies and offers (11 Dec, fix 5 and idea A).
 * Answers often end with an offer ("Want me to show how embeddings replace the word-counting trick?").
 * A: a button sends it as a real question ("Show how embeddings replace the word-counting trick.").
 * Fix 5: a reply like "yes" is shown with what it said yes to: "yes → Show a short version of each".
 */

const SHORT_REPLY = /^(yes|yeah|yep|yup|sure|ok|okay|please|yes please|sure please|go on|go ahead|continue|do it|sounds good|y)$/;

export function isShortReply(text: string): boolean {
  const plain = text.toLowerCase().replace(/[^\p{L}\s]/gu, " ").replace(/\s+/g, " ").trim();
  return SHORT_REPLY.test(plain);
}

/** Offer openings, and what to strip to turn the offer into a request. */
const OFFER = /^(?:do you want me to|would you like me to|want me to|shall i|should i|can i|could i|would it help if i)\s+(.+)$/i;
const OFFER_TO = /^(?:would you like|do you want|want)\s+to\s+(.+)$/i;
const OFFER_THING = /^(?:would you like|do you want|want)\s+(.+)$/i;

/** The offer at the end of an answer, as plain text, or null when the answer does not end with one. */
export function offerOf(markdown: string): string | null {
  const paras = markdown.trim().split(/\n\s*\n/);
  const last = paras.at(-1)?.replace(/[*_`]+/g, "").replace(/\s+/g, " ").trim() ?? "";
  if (!last.endsWith("?") || last.length > 220) return null;
  const sentence = last.split(/(?<=[.!?])\s+/).at(-1) ?? "";
  return OFFER.test(sentence) || OFFER_THING.test(sentence) ? sentence : null; // OFFER_THING covers OFFER_TO
}

/** "Want me to show how X?" → "Show how X." ; "Would you like a quiz?" → "Yes, a quiz, please." */
export function offerAsRequest(offer: string): string {
  const body = offer.replace(/\?+$/, "").trim();
  const me = OFFER.exec(body);
  if (me) return `${cap(me[1]!.replace(/\byou\b/g, "me").replace(/\byour\b/g, "my"))}.`;
  const to = OFFER_TO.exec(body);
  if (to) return `${cap(to[1]!.replace(/^see\s+/i, "show me "))}.`;
  const thing = OFFER_THING.exec(body);
  if (thing) return `Yes, ${thing[1]!.replace(/^(a|an|the|some)\s/i, (m) => m.toLowerCase())}, please.`;
  return `Yes: ${body}.`;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** For a short reply: what it said yes to, as a request ("Show a short version of each"). */
export function replyContext(messages: Message[], questionId: string): string | null {
  const i = messages.findIndex((m) => m.id === questionId);
  const q = messages[i];
  const before = messages[i - 1];
  if (!q || q.role !== "user" || !isShortReply(q.content) || before?.role !== "assistant") return null;
  const offer = offerOf(before.content);
  return offer ? cap(offerAsRequest(offer).replace(/^Yes, /, "").replace(/(, please)?\.$/, "")) : null;
}
