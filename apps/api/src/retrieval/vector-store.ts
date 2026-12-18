import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { RETRIEVAL_DIR } from "./common.ts";

/**
 * Vectors for the test books, kept in files under data/retrieval-set/vectors (git-ignored), one pair per book and
 * model: <book>.<model>.<dims>.json (which pages, in order) and .f32 (the numbers, 4 bytes each). The model and size
 * are in the file name, so two models' vectors can never be mixed. If meaning search wins, the app gets a real
 * page_vectors table; until then the app's database is left alone.
 */
const DIR = `${RETRIEVAL_DIR}/vectors`;

export interface StoredVectors {
  model: string;
  dims: number;
  refs: string[];
  vectors: Float32Array[];
}

const base = (name: string, model: string, dims: number): string => `${DIR}/${name}.${model}.${dims}`;

export function loadVectors(name: string, model: string, dims: number): StoredVectors {
  const file = base(name, model, dims);
  if (!existsSync(`${file}.json`)) return { model, dims, refs: [], vectors: [] };
  const meta = JSON.parse(readFileSync(`${file}.json`, "utf8")) as { model: string; dims: number; refs: string[] };
  if (meta.model !== model || meta.dims !== dims) throw new Error(`${file}.json holds ${meta.model}/${meta.dims}, not ${model}/${dims}`);
  const buf = readFileSync(`${file}.f32`);
  const all = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  if (all.length !== meta.refs.length * dims) throw new Error(`${file}.f32 has ${all.length} numbers, expected ${meta.refs.length * dims}`);
  const vectors = meta.refs.map((_, i) => all.slice(i * dims, (i + 1) * dims));
  return { model, dims, refs: meta.refs, vectors };
}

export function saveVectors(name: string, store: StoredVectors): void {
  mkdirSync(DIR, { recursive: true });
  const file = base(name, store.model, store.dims);
  const all = new Float32Array(store.refs.length * store.dims);
  store.vectors.forEach((v, i) => all.set(v, i * store.dims));
  writeFileSync(`${file}.f32`, Buffer.from(all.buffer));
  writeFileSync(`${file}.json`, JSON.stringify({ model: store.model, dims: store.dims, refs: store.refs }));
}
