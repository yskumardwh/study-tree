/**
 * Save as Word (13 Dec): the drawn document (SaveRender) becomes a .docx with real headings, lists, tables and
 * code. Diagrams, charts and pictures go in as pictures; maths goes in as its TeX text. Made in the browser with
 * the pinned `docx` library, loaded only when you save.
 */
import type { SaveDoc } from "./saveDoc.ts";

type Docx = typeof import("docx");
type Block = import("docx").Paragraph | import("docx").Table;
type Run = import("docx").TextRun | import("docx").ImageRun | import("docx").ExternalHyperlink;

/** Controls and screen-reader copies: not part of the reading. */
const SKIP = "button, dialog, .sr-only, .diagram-tools, .diagram-look, .diagram-retry, .diagram-big, .code-bar, .a-tools, .tb-check-foot, .katex-html, [data-save-skip]";
const MAX_W = 600; // px: the page's text width (A4, 1-inch margins) at 96 dpi
const FONT = "Georgia";
const MONO = "Consolas";

interface Style { bold?: boolean; italics?: boolean; mono?: boolean }

export async function wordBlob(doc: SaveDoc, drawn: HTMLElement): Promise<Blob> {
  const d: Docx = await import("docx");
  const blocks: Block[] = [
    new d.Paragraph({ heading: d.HeadingLevel.TITLE, children: [new d.TextRun(doc.title)] }),
  ];
  const w = new Walker(d);
  await w.blocks(drawn, blocks, 0);
  const file = new d.Document({
    creator: "Study tree",
    title: doc.title,
    styles: {
      default: { document: { run: { font: FONT, size: 22 }, paragraph: { spacing: { after: 120, line: 300 } } } },
      paragraphStyles: [
        { id: "Title", name: "Title", basedOn: "Normal", next: "Normal", run: { font: FONT, size: 40, bold: true }, paragraph: { spacing: { before: 0, after: 120 }, keepNext: true } },
        ...[32, 28, 25, 23, 22, 22].map((size, i) => ({
          id: `Heading${i + 1}`, name: `Heading ${i + 1}`, basedOn: "Normal", next: "Normal", quickFormat: true,
          run: { font: FONT, size, bold: true, color: i === 0 ? "115E57" : "22272E" },
          paragraph: { spacing: { before: i < 2 ? 320 : 200, after: 100 }, keepNext: true, outlineLevel: i },
        })),
      ],
    },
    numbering: {
      config: [
        { reference: "bullets", levels: [0, 1, 2, 3].map((level) => ({ level, format: d.LevelFormat.BULLET, text: ["•", "◦", "▪", "•"][level]!, alignment: d.AlignmentType.LEFT, style: { paragraph: { indent: { left: 360 * (level + 1), hanging: 260 } } } })) },
        ...Array.from({ length: w.numberedLists }, (_, i) => ({
          reference: `numbers-${i}`,
          levels: [0, 1, 2, 3].map((level) => ({ level, format: d.LevelFormat.DECIMAL, text: `%${level + 1}.`, alignment: d.AlignmentType.LEFT, style: { paragraph: { indent: { left: 360 * (level + 1), hanging: 300 } } } })),
        })),
      ],
    },
    sections: [{ children: blocks }],
  });
  return d.Packer.toBlob(file);
}

class Walker {
  numberedLists = 0;
  constructor(private d: Docx) {}

  /** Block-level content of `el`, appended to `out`. `quote` > 0 inside a blockquote or note. */
  async blocks(el: Element, out: Block[], quote: number): Promise<void> {
    const d = this.d;
    let inline: Run[] = [];
    const flush = () => {
      if (inline.length) out.push(this.para(inline, quote));
      inline = [];
    };
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) {
        const t = node.textContent ?? "";
        if (t.trim()) inline.push(...this.text(t, {}));
        continue;
      }
      if (!(node instanceof Element) || node.matches(SKIP)) continue;
      const tag = node.tagName.toLowerCase();
      if (isInline(node)) {
        inline.push(...(await this.inline(node, {})));
        continue;
      }
      flush();
      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1]);
        const heading = [d.HeadingLevel.HEADING_1, d.HeadingLevel.HEADING_2, d.HeadingLevel.HEADING_3, d.HeadingLevel.HEADING_4, d.HeadingLevel.HEADING_5, d.HeadingLevel.HEADING_6][level - 1]!;
        out.push(new d.Paragraph({ heading, children: await this.inline(node, {}) }));
      } else if (tag === "p") {
        const runs = await this.inline(node, {});
        if (runs.length) out.push(this.para(runs, quote));
      } else if (tag === "ul" || tag === "ol") {
        await this.list(node, out, 0, quote);
      } else if (tag === "pre") {
        for (const line of (node.textContent ?? "").replace(/\n$/, "").split("\n")) {
          out.push(new d.Paragraph({
            children: [new d.TextRun({ text: line || " ", font: MONO, size: 19 })],
            shading: { type: d.ShadingType.CLEAR, color: "auto", fill: "F1EFE8" },
            spacing: { after: 0, line: 260 },
            indent: { left: 200 + quote * 400 },
          }));
        }
        out.push(new d.Paragraph({ children: [], spacing: { after: 60 } }));
      } else if (tag === "table") {
        out.push(await this.table(node as HTMLTableElement));
        out.push(new d.Paragraph({ children: [], spacing: { after: 60 } }));
      } else if (tag === "svg" || tag === "img" || tag === "canvas") {
        const pic = await this.picture(node);
        out.push(pic ? new d.Paragraph({ children: [pic], alignment: d.AlignmentType.CENTER }) : this.missingPicture(node));
      } else if (tag === "blockquote") {
        await this.blocks(node, out, quote + 1);
      } else if (tag === "hr") {
        out.push(new d.Paragraph({ children: [], border: { bottom: { style: d.BorderStyle.SINGLE, size: 6, color: "CFCCC2", space: 1 } } }));
      } else if (node.classList.contains("katex-display") || node.classList.contains("katex")) {
        out.push(this.para(this.math(node), quote));
      } else {
        await this.blocks(node, out, quote);
      }
    }
    flush();
  }

  para(children: Run[], quote: number) {
    const d = this.d;
    return new d.Paragraph({
      children,
      ...(quote > 0
        ? { indent: { left: 400 * quote }, border: { left: { style: d.BorderStyle.SINGLE, size: 12, color: "B9D6CF", space: 8 } } }
        : {}),
    });
  }

  async list(el: Element, out: Block[], level: number, quote: number) {
    const d = this.d;
    const ordered = el.tagName.toLowerCase() === "ol";
    const reference = ordered ? `numbers-${this.numberedLists++}` : "bullets";
    for (const li of Array.from(el.children)) {
      if (li.tagName.toLowerCase() !== "li") continue;
      const runs: Run[] = [];
      const after: Element[] = [];
      for (const node of Array.from(li.childNodes)) {
        if (node.nodeType === Node.TEXT_NODE) runs.push(...this.text(node.textContent ?? "", {}));
        else if (node instanceof Element && !node.matches(SKIP)) {
          const tag = node.tagName.toLowerCase();
          if (tag === "ul" || tag === "ol" || tag === "pre" || tag === "table") after.push(node);
          else if (tag === "p") {
            if (runs.length) runs.push(new d.TextRun({ text: " " }));
            runs.push(...(await this.inline(node, {})));
          } else runs.push(...(await this.inline(node, {})));
        }
      }
      out.push(new d.Paragraph({
        children: runs,
        numbering: { reference, level: Math.min(level, 3) },
        spacing: { after: 60 },
        ...(quote > 0 ? { border: { left: { style: d.BorderStyle.SINGLE, size: 12, color: "B9D6CF", space: 8 } } } : {}),
      }));
      for (const sub of after) {
        const tag = sub.tagName.toLowerCase();
        if (tag === "ul" || tag === "ol") await this.list(sub, out, level + 1, quote);
        else {
          const wrap = document.createElement("div");
          wrap.appendChild(sub.cloneNode(true));
          await this.blocks(wrap, out, quote);
        }
      }
    }
  }

  async table(el: HTMLTableElement) {
    const d = this.d;
    const rows = Array.from(el.rows);
    const cols = Math.max(1, ...rows.map((r) => r.cells.length));
    const total = 9000; // DXA: about 6.25 inches
    const width = Math.floor(total / cols);
    const columnWidths = Array.from({ length: cols }, () => width);
    const border = { style: d.BorderStyle.SINGLE, size: 4, color: "CFCCC2" };
    return new d.Table({
      width: { size: width * cols, type: d.WidthType.DXA },
      columnWidths,
      rows: await Promise.all(rows.map(async (r, ri) => new d.TableRow({
        tableHeader: ri === 0 && r.parentElement?.tagName.toLowerCase() === "thead",
        children: await Promise.all(Array.from({ length: cols }, async (_, ci) => {
          const cell = r.cells[ci];
          const head = cell?.tagName.toLowerCase() === "th";
          const runs = cell ? await this.inline(cell, head ? { bold: true } : {}) : [];
          return new d.TableCell({
            width: { size: width, type: d.WidthType.DXA },
            borders: { top: border, bottom: border, left: border, right: border },
            ...(head ? { shading: { type: d.ShadingType.CLEAR, color: "auto", fill: "EFEDE6" } } : {}),
            margins: { top: 60, bottom: 60, left: 100, right: 100 },
            children: [new d.Paragraph({ children: runs, spacing: { after: 0 } })],
          });
        })),
      }))),
    });
  }

  async inline(el: Element, style: Style): Promise<Run[]> {
    const d = this.d;
    const out: Run[] = [];
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) {
        out.push(...this.text(node.textContent ?? "", style));
        continue;
      }
      if (!(node instanceof Element) || node.matches(SKIP)) continue;
      const tag = node.tagName.toLowerCase();
      if (node.classList.contains("katex") || node.classList.contains("katex-display")) out.push(...this.math(node));
      else if (tag === "strong" || tag === "b") out.push(...(await this.inline(node, { ...style, bold: true })));
      else if (tag === "em" || tag === "i") out.push(...(await this.inline(node, { ...style, italics: true })));
      else if (tag === "code") out.push(...(await this.inline(node, { ...style, mono: true })));
      else if (tag === "br") out.push(new d.TextRun({ text: "", break: 1 }));
      else if (tag === "a" && (node as HTMLAnchorElement).href.startsWith("http")) {
        out.push(new d.ExternalHyperlink({
          link: (node as HTMLAnchorElement).href,
          children: [new d.TextRun({ text: node.textContent ?? "", style: "Hyperlink", color: "115E57", underline: {} })],
        }));
      } else if (tag === "svg" || tag === "img") {
        const pic = await this.picture(node);
        if (pic) out.push(pic);
      } else out.push(...(await this.inline(node, style)));
    }
    return out;
  }

  text(t: string, s: Style): Run[] {
    const text = t.replace(/\s+/g, " ");
    if (!text) return [];
    return [new this.d.TextRun({
      text,
      ...(s.bold ? { bold: true } : {}),
      ...(s.italics ? { italics: true } : {}),
      ...(s.mono ? { font: MONO, size: 20 } : {}),
    })];
  }

  /** Maths: KaTeX keeps the formula's TeX source; it goes in as that text. */
  math(el: Element): Run[] {
    const tex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
    return [new this.d.TextRun({ text: tex ?? el.textContent ?? "", font: "Cambria Math", italics: !tex })];
  }

  /** A drawing or picture as a PNG; null if the browser won't allow it. */
  async picture(el: Element): Promise<import("docx").ImageRun | null> {
    const box = el.getBoundingClientRect();
    let w = Math.round(box.width) || Number(el.getAttribute("width")) || 0;
    let h = Math.round(box.height) || Number(el.getAttribute("height")) || 0;
    if (w < 2 || h < 2) return null;
    try {
      const png = await toPng(el, w, h);
      if (w > MAX_W) {
        h = Math.round((h * MAX_W) / w);
        w = MAX_W;
      }
      return new this.d.ImageRun({ type: "png", data: png, transformation: { width: w, height: h } });
    } catch {
      return null;
    }
  }

  missingPicture(el: Element) {
    const code = el.closest("figure")?.getAttribute("data-code");
    return new this.d.Paragraph({
      children: [new this.d.TextRun({ text: code ? `[Diagram: ${code.slice(0, 400)}]` : "[A picture that couldn't be copied. It is in the PDF.]", italics: true, color: "6B7079" })],
    });
  }
}

const INLINE = new Set(["a", "b", "strong", "em", "i", "code", "span", "br", "sup", "sub", "mark", "small", "kbd", "abbr", "u", "s", "del"]);
function isInline(el: Element) {
  const tag = el.tagName.toLowerCase();
  if (el.classList.contains("katex-display")) return false;
  return INLINE.has(tag);
}

/** Draws an SVG or image on a canvas (2x for sharpness) and returns PNG bytes. */
async function toPng(el: Element, w: number, h: number): Promise<Uint8Array> {
  let src: string;
  if (el.tagName.toLowerCase() === "img") src = (el as HTMLImageElement).src;
  else if (el.tagName.toLowerCase() === "canvas") src = (el as HTMLCanvasElement).toDataURL("image/png");
  else {
    const svg = el.cloneNode(true) as SVGSVGElement;
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    svg.setAttribute("width", String(w));
    svg.setAttribute("height", String(h));
    src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
  }
  const img = new Image();
  img.decoding = "sync";
  await new Promise<void>((ok, fail) => {
    img.onload = () => ok();
    img.onerror = () => fail(new Error("picture"));
    img.src = src;
  });
  const canvas = document.createElement("canvas");
  canvas.width = w * 2;
  canvas.height = h * 2;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(2, 2);
  ctx.drawImage(img, 0, 0, w, h);
  const blob = await new Promise<Blob>((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error("png"))), "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}
