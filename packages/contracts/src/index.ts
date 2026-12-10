import { z } from "zod";

/** Shapes shared by the web app and the API. One place, so a change shows up as a type error on both sides. */

export const ProviderName = z.enum(["fake", "claude"]);
export type ProviderName = z.infer<typeof ProviderName>;

export const HealthResponse = z.object({
  ok: z.literal(true),
  provider: ProviderName,
  model: z.string().nullable(),
});
export type HealthResponse = z.infer<typeof HealthResponse>;
