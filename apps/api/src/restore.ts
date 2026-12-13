import { existsSync, readFileSync, renameSync } from "node:fs";
import { basename, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { backupDirFrom, Backups, dayOf } from "./backup.ts";
import { migrate } from "./db.ts";
import { Store } from "./store.ts";

/**
 * Restore (13 Dec): pnpm restore <backup file>
 * 1. Refuses while the app is running (stop it first).
 * 2. Backs up what you have now ("study-tree-before-restore-…"), so a restore can be undone.
 * 3. Keeps the current data folder, renamed, and opens the backup into a fresh one.
 */
const arg = process.argv[2];
const dataDir = resolve(process.env.DATA_DIR ?? "../../data/pglite");
const port = Number(process.env.API_PORT ?? 4310);

const stop = (message: string): never => {
  console.error(message);
  process.exit(1);
};

if (!arg) stop("Say which backup to restore: pnpm restore <backup file>");
if (process.env.DATA_DIR === "memory") stop("DATA_DIR is \"memory\": there is nothing on disk to restore into.");
const file = resolve(process.env.INIT_CWD ?? process.cwd(), arg!);
if (!existsSync(file)) stop(`No file at ${file}`);
if (!file.endsWith(".tar.gz")) stop("A backup file ends in .tar.gz.");

const running = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) }).then(() => true, () => false);
if (running) stop(`The app is running on port ${port}. Stop it first, then restore.`);

const t = new Date();
const stamp = `${dayOf(t)}-${String(t.getHours()).padStart(2, "0")}${String(t.getMinutes()).padStart(2, "0")}`;

if (existsSync(dataDir)) {
  const current = new PGlite(dataDir);
  const dir = backupDirFrom(process.env, dataDir) ?? resolve(dataDir, "..");
  const safety = new Backups(current, new Store(current), dir);
  // Named apart from the daily copies, so it is never pruned with them.
  const kept = (await safety.make("now", `study-tree-before-restore-${stamp}.tar.gz`)).file;
  await current.close();
  console.log(`Saved what you had: ${resolve(dir, kept)}`);
  const old = `${dataDir}-before-restore-${stamp}`;
  renameSync(dataDir, old);
  console.log(`Kept the old data folder as: ${old}`);
}

const restored = new PGlite(dataDir, { loadDataDir: new Blob([readFileSync(file)]) });
await migrate(restored);
const chats = await restored.query<{ n: number }>("SELECT count(*)::int AS n FROM conversations");
await restored.close();
console.log(`Restored ${basename(file)}: ${chats.rows[0]?.n ?? 0} chats. Start the app again.`);
