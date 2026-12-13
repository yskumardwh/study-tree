import { buildApp } from "./app.ts";
import { openDb } from "./db.ts";
import { createProvider } from "./provider.ts";
import { Store } from "./store.ts";
import { Backups, backupDirFrom } from "./backup.ts";

const port = Number(process.env.API_PORT ?? 4310);
const dataDir = process.env.DATA_DIR ?? "../../data/pglite";
const provider = await createProvider(process.env);
const db = await openDb(dataDir);
const store = new Store(db);
const backups = new Backups(db, store, backupDirFrom(process.env, dataDir));
const app = buildApp({ provider, store, backups });

// Backup (13 Dec): the daily copy when the app starts, and every hour after (the app may stay open past midnight).
const daily = () =>
  backups.daily().then(
    (b) => b && console.log(`backup saved: ${backups.dir}\\${b.file}`),
    (err) => console.error("daily backup failed:", err),
  );
void daily();
const hourly = setInterval(() => void daily(), 60 * 60 * 1000);

// 127.0.0.1 only: the server holds the AI credentials and the data, and must not be reachable from the network.
await app.listen({ host: "127.0.0.1", port });
console.log(
  `study tree API on http://127.0.0.1:${port} (provider: ${provider.name}${provider.model ? `, ${provider.model}` : ""}; data: ${dataDir}; backups: ${backups.dir ?? "off"})`,
);

const shutdown = async () => {
  clearInterval(hourly);
  await app.close();
  await db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
