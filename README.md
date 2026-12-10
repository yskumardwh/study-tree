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
pnpm test:e2e             # Playwright, fake provider, starts both servers itself
```

## Layout
- `apps/web`: React + Vite (screens, context builder later)
- `apps/api`: Fastify on 127.0.0.1 (data in PGlite from step 2, AI credentials, `ChatProvider`)
- `packages/contracts`: zod schemas shared by both

## Build steps (proposal item 7)
1. Skeleton: web + API, health route, fake provider, one Playwright test ← **done**
2. Chat with streaming, PGlite store, Claude provider (Sonnet 5.5)
3. Highlight to ask + side panel, branch titles, context builder
4. "You were here" + resume card
5. "What I learned" key points + revision page
6. JSON export/import, token counter, full Playwright pass

Versions are pinned exactly (`.npmrc` save-exact); no routine upgrades.
