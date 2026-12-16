/**
 * Phase 1a slice 1 (16 Dec): a tiny PDF made in code, for tests. No textbook ever goes into the repo.
 * Each page is a list of lines; an empty list makes a page with no text, like a scan.
 * Plain ASCII only (the built-in Helvetica font).
 */
export function makePdf(pages: string[][]): Buffer {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length; // object number
  };
  const catalog = add(""); // filled in below
  const pagesObj = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids: number[] = [];
  for (const page of pages) {
    // Long lines wrap, as in a real book; otherwise text past the page edge would be lost.
    const lines = page.flatMap((line, i) => (i === 0 ? [line] : wrap(line, 95)));
    const ops = lines
      .map((line, i) => {
        const safe = line.replace(/[\\()]/g, (c) => `\\${c}`);
        // The first line stands apart, like a heading in a real book, so pdftotext keeps it on its own line.
        return `BT /F1 11 Tf 56 ${760 - i * 16 - (i > 0 ? 14 : 0)} Td (${safe}) Tj ET`;
      })
      .join("\n");
    const content = add(`<< /Length ${Buffer.byteLength(ops, "latin1")} >>\nstream\n${ops}\nendstream`);
    kids.push(
      add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`),
    );
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/**
 * A small "book": PDF pages 1-2 are front matter with no number, then printed page N sits on PDF page N + 2
 * (a running header with the number first, like OpenStax). The last page is a review-questions page.
 */
export function sampleBook(): Buffer {
  const pages: string[][] = [
    ["Human Physiology", "A small test book"],
    ["Contents", "1 The Heart"],
  ];
  const topics = [
    "The heart pumps blood through two circuits.",
    "Cardiac muscle cells are joined by intercalated discs.",
    "The sinoatrial node sets the heart rate.",
    "Stroke volume is the blood pumped in one beat.",
    "Cardiac output is heart rate times stroke volume.",
  ];
  topics.forEach((t, i) => {
    const printed = i + 1;
    pages.push(printed % 2 ? [`1 - The Heart`, t, "", `${printed}`] : [`${printed}`, "1 - The Heart", t]);
  });
  pages.push(["6", "1 - The Heart", "Review Questions", "1. What does the sinoatrial node do?"]);
  return makePdf(pages);
}

/** A line split at spaces into lines of at most `width` characters. */
function wrap(line: string, width: number): string[] {
  const out: string[] = [];
  let current = "";
  for (const word of line.split(" ")) {
    if (current && current.length + 1 + word.length > width) {
      out.push(current);
      current = word;
    } else current = current ? `${current} ${word}` : word;
  }
  return [...out, current];
}
