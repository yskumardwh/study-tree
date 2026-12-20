import { describe, expect, it } from "vitest";
import { FakeEmbedder } from "./retrieval/vectors.ts";
import { byMeaning, byWords, served, toolText, type ToolDef } from "./tool-loadout.ts";

const t = (name: string, description: string): ToolDef => ({ name, description, inputSchema: { type: "object" } });
const TOOLS = [
  t("create_event", "Creates an event on the given calendar."),
  t("create_file", "Call this tool to create or upload a File to Google Drive."),
  t("make_cards", "To make revision cards on a topic from its book pages."),
  t("search_my_books", "Word search in one subject's own textbooks."),
  t("trash_file", "Moves a Drive file to the trash."),
];

describe("tool loadout", () => {
  it("compares the name's words and the description, cut when asked", () => {
    expect(toolText(TOOLS[0]!)).toBe("create event: Creates an event on the given calendar.");
    expect(toolText(TOOLS[0]!, 7)).toBe("create event: Creates");
  });

  it("chooses by words, best first", () => {
    const choose = byWords(TOOLS);
    expect(choose("make revision cards on the heart", 2)[0]).toBe("make_cards");
    expect(choose("add an event to my calendar", 1)).toEqual(["create_event"]);
  });

  it("chooses by meaning with any embedder", async () => {
    const m = await byMeaning(TOOLS, new FakeEmbedder());
    expect(await m.choose("search my textbooks", 1)).toEqual(["search_my_books"]);
    expect(m.tokens).toBe(0);
  });

  it("a request is served only when every need has one of its tools chosen", () => {
    expect(served(["my_plan", "create_event"], [["my_plan"], ["create_event"]])).toBe(true);
    expect(served(["my_plan"], [["my_plan"], ["create_event"]])).toBe(false);
    expect(served(["search_events"], [["list_events", "search_events"]])).toBe(true);
  });
});
