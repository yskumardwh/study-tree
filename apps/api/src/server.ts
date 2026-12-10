import { buildApp } from "./app.ts";
import { createProvider } from "./provider.ts";

const port = Number(process.env.API_PORT ?? 4310);
const provider = createProvider(process.env);
const app = buildApp(provider);

// 127.0.0.1 only: the server holds the AI credentials and must not be reachable from the network.
await app.listen({ host: "127.0.0.1", port });
console.log(`study tree API on http://127.0.0.1:${port} (provider: ${provider.name})`);
