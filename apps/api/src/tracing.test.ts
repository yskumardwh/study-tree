import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { traced, tracedClient, tracingOn } from "./tracing.ts";

/** R1a (19 Dec): tracing is off unless both settings are there, and when off nothing is wrapped or sent. */
describe("tracing", () => {
  it("is on only with LANGSMITH_TRACING=true and a key", () => {
    expect(tracingOn({})).toBe(false);
    expect(tracingOn({ LANGSMITH_TRACING: "true" })).toBe(false);
    expect(tracingOn({ LANGSMITH_API_KEY: "k" })).toBe(false);
    expect(tracingOn({ LANGSMITH_TRACING: "false", LANGSMITH_API_KEY: "k" })).toBe(false);
    expect(tracingOn({ LANGSMITH_TRACING: "true", LANGSMITH_API_KEY: "k" })).toBe(true);
  });

  it("tests run with it off: steps and the Claude client are left exactly as they are", () => {
    expect(tracingOn()).toBe(false);
    const step = async (a: number, b: number) => a + b;
    expect(traced("add", step)).toBe(step);
    const client = new Anthropic({ apiKey: "not-used" });
    expect(tracedClient(client)).toBe(client);
  });
});
