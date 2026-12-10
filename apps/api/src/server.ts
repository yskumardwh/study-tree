import { buildApp } from "./app.ts";
import { openDb } from "./db.ts";
import { createProvider } from "./provider.ts";
import { Store } from "./store.ts";

const port = Number(process.env.API_PORT ?? 4310);
const dataDir = process.env.DATA_DIR ?? "../../data/pglite";
const provider = await createProvider(process.env);
const db = await openDb(dataDir);
const app = buildApp({ provider, store: new Store(db) });

// 127.0.0.1 only: the server holds the AI credentials and the data, and must not be reachable from the network.
await app.listen({ host: "127.0.0.1", port });
console.log(
  `study tree API on http://127.0.0.1:${port} (provider: ${provider.name}${provider.model ? `, ${provider.model}` : ""}; data: ${dataDir})`,
);

const shutdown = async () => {
  await app.close();
  await db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
