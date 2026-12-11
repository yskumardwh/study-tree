# Study tree

A branching study chat built for revision. Personal v0.
Proposal and architecture: `C:\dev\proposals\2026-12-09-study-tree-v0.md` (preview: `.html` next to it).

## Run
```
pnpm install
cp .env.example .env      # PROVIDER=fake works with no key
pnpm dev                  # API on 127.0.0.1:4310, app on http://127.0.0.1:5310
```

## Check
```
pnpm typecheck
pnpm test                 # unit tests (Vitest)
pnpm test:e2e             # Playwright, fake provider, own ports 4311/5311 (safe while pnpm dev runs)
```

## Layout
- `apps/web`: React + Vite (screens)
- `apps/api`: Fastify on 127.0.0.1 (data in PGlite under `data/`, AI credentials, `ChatProvider`, context builder)
- `packages/contracts`: zod schemas shared by both

## Build steps (proposal item 7)
1. Skeleton: web + API, health route, fake provider, one Playwright test (done)
2. Chat with streaming, PGlite store, Claude provider (Sonnet 5.5) (done)
3. Highlight to ask + side panel, branch titles, context builder (done)
3b. Look A (study notebook), outline tree, map view, branch marks, short-question names, Try again (proposal 2026-12-10) ← **done**
4. "You were here" + resume card
5. "What I learned" key points + revision page
6. JSON export/import, token counter, full Playwright pass

Versions are pinned exactly (`.npmrc` save-exact); no routine upgrades.

## Use Claude
1. Sign in once: `ant auth login` (or put `ANTHROPIC_API_KEY=` in `.env`).
2. In `.env` set `PROVIDER=claude`, then `pnpm dev`. The sidebar shows `claude provider, claude-sonnet-5-5`.
