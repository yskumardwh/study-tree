import { useEffect, useRef, useState } from "react";
import { printElement } from "./print.ts";
import { downloadBlob, fileName, toMarkdown, type SaveDoc } from "./saveDoc.ts";

/**
 * Save as PDF, Word or Markdown (13 Dec): one menu, used under a note, in a chat's ⋯ menu and on a topic page.
 * Everything is made in the browser; no Claude calls, nothing sent anywhere.
 */
export function SaveMenu(props: {
  /** Makes the document when a choice is picked (a whole chat is fetched then). */
  build: () => Promise<SaveDoc> | SaveDoc;
  /** Text on the button. */
  label?: string;
  className?: string;
  /** Open at once, as a submenu of another menu; closing returns to it. */
  open?: boolean;
  onClose?: () => void;
}) {
  const [open, setOpen] = useState(props.open === true);
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; error?: boolean } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc, true);
    box.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function close() {
    setOpen(false);
    props.onClose?.();
  }

  async function save(kind: "pdf" | "word" | "md") {
    setOpen(false);
    setBusy(kind === "pdf" ? "Getting the PDF ready…" : kind === "word" ? "Making the Word file…" : "Making the Markdown file…");
    setSaid(null);
    let drawn: HTMLElement | null = null;
    try {
      const doc = await props.build();
      if (kind === "md") {
        const name = fileName(doc.title, "md");
        downloadBlob(new Blob([toMarkdown(doc)], { type: "text/markdown;charset=utf-8" }), name);
        setSaid({ text: `Downloaded ${name}.` });
        return;
      }
      const { renderDoc } = await import("./SaveRender.tsx");
      drawn = await renderDoc(doc);
      if (kind === "word") {
        const { wordBlob } = await import("./saveWord.ts");
        const name = fileName(doc.title, "docx");
        downloadBlob(await wordBlob(doc, drawn), name);
        setSaid({ text: `Downloaded ${name}. It opens in Word and Google Docs.` });
      } else {
        drawn.classList.remove("save-render");
        const content = drawn;
        drawn = null; // the print page owns it now, and removes it after printing
        setSaid({ text: "In the print window, pick “Save as PDF” as the printer." });
        printElement(content, doc.title, doc.sub || undefined);
      }
    } catch (err) {
      setSaid({ text: `Couldn't save it: ${err instanceof Error ? err.message : String(err)}. Try again.`, error: true });
    } finally {
      drawn?.remove();
      setBusy(null);
      // Opened from another menu: the message stays a few seconds, then the box goes.
      if (props.onClose) window.setTimeout(props.onClose, 6000);
    }
  }

  return (
    <div className={`save-menu-box ${props.className ?? ""}`} ref={box}>
      {props.open === undefined && (
        <button type="button" className="save-btn" aria-haspopup="menu" aria-expanded={open} disabled={busy !== null}
          onClick={() => setOpen((o) => !o)}>
          {props.label ?? "Save"} <span aria-hidden="true">▾</span>
        </button>
      )}
      {open && (
        <div className="save-menu" role="menu" aria-label="Save as">
          <button type="button" role="menuitem" onClick={() => void save("pdf")}>PDF<small>Opens the print window: pick “Save as PDF”</small></button>
          <button type="button" role="menuitem" onClick={() => void save("word")}>Word (.docx)<small>Headings, lists and tables; diagrams as pictures</small></button>
          <button type="button" role="menuitem" onClick={() => void save("md")}>Markdown (.md)<small>Plain text, for your notes folder</small></button>
        </div>
      )}
      {(busy || said) && (
        <p className={said?.error ? "save-said error" : "save-said"} role="status">{busy ?? said?.text}</p>
      )}
    </div>
  );
}
