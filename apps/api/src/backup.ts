import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Db } from "./db.ts";
import { chatsAsMarkdown } from "./export.ts";
import type { Store } from "./store.ts";

/**
 * Backup (13 Dec): a full copy of the database, made by the database itself while the app runs (dumpDataDir),
 * so it is never a half-written folder copy. Once a day automatically, or on "Back up now". The last KEEP are kept.
 * The default folder is in OneDrive, so a copy also leaves the laptop. Credentials are not in the database, so not in a backup.
 */
export const KEEP = 14;
const FILE = /^study-tree-\d{4}-\d{2}-\d{2}(-\d{4})?\.tar\.gz$/;

export interface BackupFile { file: string; at: string }

/** BACKUP_DIR: "off" turns backups off; unset means OneDrive\study-tree-backups. An in-memory database is never backed up. */
export function backupDirFrom(env: NodeJS.ProcessEnv, dataDir: string): string | null {
  const set = env.BACKUP_DIR?.trim();
  if (set === "off" || dataDir === "memory") return null;
  return set || join(homedir(), "OneDrive", "study-tree-backups");
}

const pad = (n: number) => String(n).padStart(2, "0");
/** Local date and time, so "today" is your today. */
export const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeOf = (d: Date) => `${pad(d.getHours())}${pad(d.getMinutes())}`;

export class Backups {
  constructor(
    private readonly db: Db,
    private readonly store: Store,
    readonly dir: string | null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Backup files, newest first. */
  list(): BackupFile[] {
    if (!this.dir || !existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((f) => FILE.test(f))
      .map((f) => ({ file: f, at: statSync(join(this.dir!, f)).mtime.toISOString() }))
      .sort((a, b) => b.at.localeCompare(a.at) || b.file.localeCompare(a.file));
  }

  last(): BackupFile | null {
    return this.list()[0] ?? null;
  }

  /** "Back up now" names the file with the time too, so it never replaces today's daily copy. */
  async make(kind: "daily" | "now", name?: string): Promise<BackupFile> {
    if (!this.dir) throw new Error("Backups are off.");
    mkdirSync(this.dir, { recursive: true });
    const t = this.now();
    await this.db.waitReady;
    const file = name ?? (kind === "daily" ? `study-tree-${dayOf(t)}.tar.gz` : `study-tree-${dayOf(t)}-${timeOf(t)}.tar.gz`);
    const blob = await this.db.dumpDataDir("gzip");
    const bytes = Buffer.from(await blob.arrayBuffer());
    // Written beside it first, then renamed: a backup that broke off halfway never looks like a good one.
    const part = join(this.dir, `${file}.part`);
    writeFileSync(part, bytes);
    renameSync(part, join(this.dir, file));
    this.prune();
    return { file, at: statSync(join(this.dir, file)).mtime.toISOString() };
  }

  /** The daily copy: only if there is none for today yet. */
  async daily(): Promise<BackupFile | null> {
    if (!this.dir) return null;
    const today = `study-tree-${dayOf(this.now())}`;
    if (this.list().some((b) => b.file.startsWith(today))) return null;
    return this.make("daily");
  }

  private prune() {
    for (const old of this.list().slice(KEEP)) {
      try {
        unlinkSync(join(this.dir!, old.file));
      } catch {
        // A file OneDrive holds open is removed next time.
      }
    }
  }

  /** Readable export (13 Dec): one Markdown file per chat, in a dated folder beside the backups. */
  async exportMarkdown(): Promise<{ folder: string; chats: number }> {
    if (!this.dir) throw new Error("Backups are off, so there is no folder to export to.");
    const t = this.now();
    const folder = join(this.dir, `study-tree-markdown-${dayOf(t)}-${timeOf(t)}`);
    mkdirSync(folder, { recursive: true });
    const files = await chatsAsMarkdown(this.store);
    for (const f of files) writeFileSync(join(folder, f.name), f.text, "utf8");
    return { folder, chats: files.length };
  }
}
