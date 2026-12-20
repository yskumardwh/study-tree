# study tree

A branching study chat. Ask Claude a question, then select any words in the answer and ask about them on the side, without losing your place. Every chat grows into a tree you can revise from.

Built in December 2026 by vibe coding with Claude Code: every feature was proposed, approved, built and tested through prompts.

## What it does
- **Highlight to ask:** select words in an answer; a side chat opens next to it, and Claude knows which words you mean. Side chats go up to 5 levels deep.
- **Bring it back:** a side chat's answer comes back to the main chat as a short note.
- **Branch graph:** the sidebar draws each chat like a Git history: the main chat is one lane; side chats branch off and merge back.
- **What I learned:** turn a side chat into 3 to 5 key points with a topic.
- **Revision and Topics:** what's due for revision, and a tile for each topic you've studied.
- **Teaching answers:** diagrams (Mermaid), charts (Vega-Lite), maths (KaTeX), tables, "Key idea" and "Check yourself" blocks.
- **Answer as:** choose who answers (a persona), and tell the app about yourself once.
- **Answer again** keeps every version; switch between them or delete one.
- **Smarter search (optional):** with a Voyage key (`VOYAGE_API_KEY` in `.env`), questions find book pages by meaning as well as words, and a reranker picks the best. Off until you turn it on in My books; each book is prepared once.
- **Your data stays yours:** stored on your own computer; daily backup, Markdown export, restore.

## Run
```
pnpm install
cp .env.example .env      # PROVIDER=fake works with no key
pnpm dev                  # API on 127.0.0.1:4310, app on http://127.0.0.1:5310
```

To use Claude: sign in once with `ant auth login` (or put `ANTHROPIC_API_KEY=` in `.env`), set `PROVIDER=claude` in `.env`, then `pnpm dev`.

## Check
```
pnpm typecheck
pnpm test                 # server tests (Vitest)
pnpm test:e2e             # browser tests (Playwright) with a fake AI, own ports 4311/5311
pnpm --filter @study-tree/api eval all   # eval suites (promptfoo): free from saved results; --yes buys what's missing
```

## Layout
- `apps/web`: React + Vite (screens)
- `apps/api`: Fastify on 127.0.0.1 (data in PGlite under `data/`, the AI provider, what Claude is told)
- `packages/contracts`: zod schemas shared by both

Versions are pinned exactly (`.npmrc` save-exact).

## Rights
Copyright © 2026 the author. All rights reserved.
You may read this code. You may not copy, change, publish or use it in other work without written permission.
