import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { Backups, backupDirFrom, KEEP } from "./backup.ts";
import { migrate, openDb, type Db } from "./db.ts";
import { FakeProvider } from "./provider.ts";
import { Store } from "./store.ts";

let db: Db;
let store: Store;
let dir: string;

beforeEach(async () => {
  db = await openDb("memory");
  store = new Store(db);
  dir = mkdtempSync(join(tmpdir(), "st-backup-"));
});
afterEach(async () => {
  await db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function chatWithSideChatAndNote(app: ReturnType<typeof buildApp>) {
  const { mainThread, conversation } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
  await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "what is RAG" } });
  const [, a] = await store.listMessages(mainThread.id);
  const { thread } = (await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/branches`,
    payload: { messageId: a!.id, start: 0, end: 4, quote: "Fake" } })).json();
  await app.inject({ method: "POST", url: `/api/threads/${thread.id}/messages`, payload: { content: "why fake?" } });
  await app.inject({ method: "POST", url: `/api/messages/${a!.id}/notes`, payload: { start: 0, end: 4, quote: "Fake", body: "made up" } });
  return { conversation };
}

describe("backup (13 Dec)", () => {
  it("is off for an in-memory database or BACKUP_DIR=off; defaults to OneDrive", () => {
    expect(backupDirFrom({}, "memory")).toBeNull();
    expect(backupDirFrom({ BACKUP_DIR: "off" }, "../../data/pglite")).toBeNull();
    expect(backupDirFrom({}, "../../data/pglite")).toMatch(/OneDrive[\\/]study-tree-backups$/);
    expect(backupDirFrom({ BACKUP_DIR: "D:\\b" }, "../../data/pglite")).toBe("D:\\b");
  });

  it("says when backups are off, and refuses Back up now", async () => {
    const app = buildApp({ provider: new FakeProvider(), store, backups: new Backups(db, store, null) });
    expect((await app.inject({ method: "GET", url: "/api/backup" })).json()).toEqual({ enabled: false, dir: null, last: null });
    expect((await app.inject({ method: "POST", url: "/api/backup" })).statusCode).toBe(409);
  });

  it("Back up now saves a copy that opens again with the chats in it", async () => {
    const backups = new Backups(db, store, dir, () => new Date(2026, 11, 13, 18, 40));
    const app = buildApp({ provider: new FakeProvider(), store, backups });
    await chatWithSideChatAndNote(app);
    const made = (await app.inject({ method: "POST", url: "/api/backup" })).json();
    expect(made).toMatchObject({ backup: { file: "study-tree-2026-12-13-1840.tar.gz" }, dir });
    expect((await app.inject({ method: "GET", url: "/api/backup" })).json()).toMatchObject({ enabled: true, last: { file: made.backup.file } });

    // The restore path: the copy opens into a fresh database with the chat, side chat and note.
    const copy = new PGlite({ loadDataDir: new Blob([readFileSync(join(dir, made.backup.file))]) });
    await migrate(copy);
    const n = await copy.query<{ c: number; t: number; k: number }>(
      "SELECT (SELECT count(*)::int FROM conversations) AS c, (SELECT count(*)::int FROM threads) AS t, (SELECT count(*)::int FROM notes) AS k");
    expect(n.rows[0]).toEqual({ c: 1, t: 2, k: 1 });
    await copy.close();
  });

  it("makes one daily copy per day and keeps the last 14", async () => {
    let day = 1;
    const backups = new Backups(db, store, dir, () => new Date(2026, 11, day, 9, 0));
    expect(await backups.daily()).toMatchObject({ file: "study-tree-2026-12-01.tar.gz" });
    expect(await backups.daily()).toBeNull(); // same day: nothing new
    for (day = 2; day <= KEEP + 3; day++) await backups.daily();
    const files = readdirSync(dir).filter((f) => f.endsWith(".tar.gz"));
    expect(files).toHaveLength(KEEP);
    expect(files).not.toContain("study-tree-2026-12-01.tar.gz");
    expect(readdirSync(dir).some((f) => f.endsWith(".part"))).toBe(false);
  });

  it("exports every chat as readable Markdown, side chats and notes under their answer", async () => {
    const backups = new Backups(db, store, dir, () => new Date(2026, 11, 13, 18, 41));
    const app = buildApp({ provider: new FakeProvider(), store, backups });
    await chatWithSideChatAndNote(app);
    const res = (await app.inject({ method: "POST", url: "/api/export/markdown" })).json();
    expect(res).toEqual({ folder: join(dir, "study-tree-markdown-2026-12-13-1841"), chats: 1 });
    const [name] = readdirSync(res.folder);
    expect(name).toBe("01 what is RAG.md");
    const text = readFileSync(join(res.folder, name!), "utf8");
    expect(text).toContain("# what is RAG");
    expect(text).toContain("## 1. what is RAG");
    expect(text).toContain("Fake answer to: what is RAG");
    expect(text).toContain("> **Your note** on “Fake”: made up");
    expect(text).toContain("### Side chat:");
    expect(text).toContain("#### Q: why fake?");
    expect(text).toContain("> From the words: “Fake”");
  });
});
