import Fastify, { type FastifyInstance } from "fastify";
import { HealthResponse } from "@study-tree/contracts";
import type { ChatProvider } from "./provider.ts";

export function buildApp(provider: ChatProvider): FastifyInstance {
  const app = Fastify({ logger: false });

  app.get("/api/health", async () => {
    const body: HealthResponse = { ok: true, provider: provider.name, model: provider.model };
    return HealthResponse.parse(body);
  });

  return app;
}
