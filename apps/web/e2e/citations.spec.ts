import { expect, test } from "@playwright/test";
import { citeOrder, pageMap, rehypeCites, trimPartialLabel } from "../src/citations.ts";

/**
 * Numbered sources (20 Dec 2026), the numbering step on its own (no browser): labels become hidden text plus a small
 * number, the hidden text keeps exactly the characters highlights counted before, and code is left alone.
 */

type Node = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Node[] };
const p = (...children: Node[]): Node => ({ type: "element", tagName: "p", properties: {}, children });
const t = (value: string): Node => ({ type: "text", value });

function run(tree: Node, text: string, pages = [{ label: "Heart p. 4", materialId: "m", pdfPage: 6 }]) {
  rehypeCites({ order: citeOrder(text), pages: pageMap(pages) })(tree as never);
  return tree;
}
/** All the text in reading order, as highlights count it (numbers are data-no-anchor, so left out). */
const counted = (n: Node): string =>
  n.type === "text" ? n.value! : n.properties?.dataNoAnchor === "" ? "" : (n.children ?? []).map(counted).join("");
/** What the eye sees: hidden labels left out, numbers in. */
const seen = (n: Node): string =>
  n.type === "text" ? n.value! : (n.properties?.className as string[] | undefined)?.includes("cite-label") ? "" : (n.children ?? []).map(seen).join("");
const sups = (n: Node): Node[] => (n.tagName === "sup" ? [n] : (n.children ?? []).flatMap(sups));

test("numbers in order of first use; the same page keeps its number; the number goes after the full stop", () => {
  const text = "Renin is released [Heart p. 4]. ACE acts [Heart p. 9]. Then aldosterone [Heart p. 4].";
  const tree = run(p(t(text)), text);
  expect(seen(tree)).toBe("Renin is released.1 ACE acts.2 Then aldosterone.1");
  // Highlights count the same characters as before the change.
  expect(counted(tree)).toBe(text);
  const [first, second] = sups(tree);
  expect(first!.properties).toMatchObject({ className: ["cite"], dataNoAnchor: "" });
  expect(first!.children![0]!.properties).toMatchObject({ href: "/api/materials/m/file#page=6", title: "Heart p. 4" });
  // A page not among those given: a number, no link.
  expect(second!.children![0]!.tagName).toBe("span");
});

test("two labels in one place share it; a repeated label shows once", () => {
  const text = "The node sets the rate [Heart p. 4] [Heart p. 5] [Heart p. 4], quickly.";
  const tree = run(p(t(text)), text);
  expect(seen(tree)).toBe("The node sets the rate,1,2 quickly.");
  expect(counted(tree)).toBe(text);
});

test("labels in code, links and maths are left alone; text without labels is untouched", () => {
  const text = "See [Heart p. 4] and `[Heart p. 4]`.";
  const code: Node = { type: "element", tagName: "code", properties: {}, children: [t("[Heart p. 4]")] };
  const tree = run(p(t("See [Heart p. 4] and "), code, t(".")), text);
  expect(seen(tree)).toBe("See1 and [Heart p. 4].");
  const plain = run(p(t("No labels here [1].")), "No labels here [1].");
  expect(seen(plain)).toBe("No labels here [1].");
});

test("a label still arriving is held back; printed and PDF page labels both count", () => {
  expect(trimPartialLabel("The kidney releases renin [anatomy-and-phys")).toBe("The kidney releases renin");
  expect(trimPartialLabel("Done [Heart p. 4].")).toBe("Done [Heart p. 4].");
  expect([...citeOrder("A [Heart PDF p. 12]. B [Long book name… p. 1172].").keys()]).toEqual(["Heart PDF p. 12", "Long book name… p. 1172"]);
});
