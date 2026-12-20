import { openDb } from "../src/db.ts";
import { saveVectors } from "../src/retrieval/vector-store.ts";

/**
 * R5 step 3 (20 Dec): the Computer Science book's page vectors for the bench, copied from the app's database, where
 * smarter search made them when the book was added (voyage-4, 1024). Nothing is bought again. Run on a copy of the
 * database, never the live one:  tsx evals/cs-vectors.ts <copy of data/pglite>
 */
const CS_MATERIAL = "08590354-2dc1-4a4c-9f4f-222512019596";
const dir = process.argv[2];
if (!dir) throw new Error("Give a copy of the app's data/pglite folder.");
const db = await openDb(dir);
const rows = (await db.query<{ pdf_page: number; model: string; dims: number; vector: Uint8Array }>(
  "SELECT pdf_page, model, dims, vector FROM page_vectors WHERE material_id = $1 ORDER BY pdf_page", [CS_MATERIAL],
)).rows;
await db.close();
const models = new Set(rows.map((r) => `${r.model}/${r.dims}`));
if (models.size !== 1 || !models.has("voyage-4/1024")) throw new Error(`Expected voyage-4/1024 only, found ${[...models].join(", ") || "none"}`);
const vectors = rows.map((r) => {
  const b = Buffer.from(r.vector);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
});
saveVectors("cs", { model: "voyage-4", dims: 1024, refs: rows.map((r) => `cs:${r.pdf_page}`), vectors });
console.log(`Saved ${rows.length} page vectors (pages ${rows[0]?.pdf_page}–${rows.at(-1)?.pdf_page}).`);
