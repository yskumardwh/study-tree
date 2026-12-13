import { useEffect, useState } from "react";
import type { BackupStatus } from "@study-tree/contracts";
import { api } from "./api.ts";

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Backup (13 Dec), at the foot of the sidebar: when the last copy was made, "Back up now",
 * and "Save chats as Markdown". No Claude calls. Restore is a command (pnpm restore), on purpose.
 */
export function BackupBox() {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [busy, setBusy] = useState<"backup" | "export" | null>(null);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);

  useEffect(() => {
    void api.backupStatus().then(setStatus, () => setStatus(null));
  }, []);

  if (!status) return null;
  if (!status.enabled) {
    return <p className="backup-box off">Backups are off (BACKUP_DIR in .env).</p>;
  }

  const backUp = async () => {
    setBusy("backup");
    setSaid(null);
    try {
      const made = await api.backupNow();
      setStatus((s) => s && { ...s, last: made.backup });
      setSaid({ text: `Backed up to ${made.dir}` });
    } catch (err) {
      setSaid({ text: (err as Error).message, bad: true });
    } finally {
      setBusy(null);
    }
  };

  const exportMd = async () => {
    setBusy("export");
    setSaid(null);
    try {
      const done = await api.exportMarkdown();
      setSaid({ text: `Saved ${done.chats} ${done.chats === 1 ? "chat" : "chats"} as Markdown in ${done.folder}` });
    } catch (err) {
      setSaid({ text: (err as Error).message, bad: true });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="backup-box" aria-label="Backup">
      <p className="bb-last" title={status.dir ?? undefined}>
        {status.last ? `Last backup: ${when(status.last.at)}` : "No backup yet"}
      </p>
      <div className="bb-actions">
        <button type="button" onClick={() => void backUp()} disabled={busy !== null}>
          {busy === "backup" ? "Backing up…" : "Back up now"}
        </button>
        <button type="button" onClick={() => void exportMd()} disabled={busy !== null}>
          {busy === "export" ? "Saving…" : "Save chats as Markdown"}
        </button>
      </div>
      {said && <p className={said.bad ? "bb-said bad" : "bb-said"} role="status">{said.text}</p>}
    </section>
  );
}
