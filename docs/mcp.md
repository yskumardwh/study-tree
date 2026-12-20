# Study tree in the Claude desktop app (MCP)

R6 step 6 (20 Dec 2026). Study tree offers six read-only tools to the Claude desktop app on your laptop. In the Claude
app you can then ask, for example: *"What are my weak topics in Anatomy? Make me revision cards for the worst one,
from my book."*

| Tool | What it gives Claude |
|---|---|
| `my_subjects` | your subjects, their books and syllabus topics with progress |
| `search_my_books` | up to 8 pages of one subject's books that match some words (word search, free) |
| `my_weak_topics` | the topics that need work and why (red points, red links, taught but not checked) |
| `my_plan` | your saved study plan: exam date, today, missed topics, every day |
| `show_map` | a topic's ideas and links from Connect the ideas, each with its check |
| `make_cards` | a topic's revision cards and its first four book pages, to make new cards from |

The tools only read. They call no model, so they cost nothing; the Claude app's own use is on your Claude plan. The
Claude app asks before each tool call. What a tool returns (your topic names, progress and book pages) goes to
Claude in that chat.

## Add it

1. Study tree must be running (`pnpm dev`): the tools read from it at `http://127.0.0.1:4310`.
2. In the Claude desktop app: **Settings → Developer → Edit Config**. That opens `claude_desktop_config.json`.
3. Add `study-tree` under `mcpServers` (keep any servers already there):

```json
{
  "mcpServers": {
    "study-tree": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": [
        "--import",
        "file:///C:/dev/study-tree/apps/api/node_modules/tsx/dist/loader.mjs",
        "C:\\dev\\study-tree\\apps\\api\\src\\mcp-stdio.ts"
      ]
    }
  }
}
```

4. Quit the Claude app fully (also from the tray) and open it again. In a new chat, study tree's six tools should be listed in the
   chat's tools menu.

If study tree runs on another port, add `"env": { "STUDY_TREE_API": "http://127.0.0.1:PORT" }` beside `args`.

## If it doesn't work

- **"Study tree is not running"** in a tool's answer: start `pnpm dev`, then ask again.
- **No tools in the Claude app:** Settings → Developer shows the server and its log. The server writes one line,
  `study tree MCP server: reading http://127.0.0.1:4310`, when it starts.
- The tests (`src/mcp-server.test.ts`) call every tool through a real MCP client, without the Claude app.
