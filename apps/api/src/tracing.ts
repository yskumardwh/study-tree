import type Anthropic from "@anthropic-ai/sdk";
import { traceable } from "langsmith/traceable";
import { wrapAnthropic } from "langsmith/wrappers/anthropic";

/**
 * R1a (19 Dec 2026): LangSmith tracing, without LangChain. Each answer becomes one trace with its steps as children:
 * Haiku's search terms, finding pages (word or smarter search), the answer from Claude, and the answer check. Each step
 * shows its time; Claude calls also show their tokens.
 *
 * Off unless .env has LANGSMITH_TRACING=true and LANGSMITH_API_KEY (tests never set them). When off, nothing is wrapped
 * and nothing is sent. When on, questions and book pages go to LangSmith (a US cloud service): fine for the founder's own
 * use; for pilot students it stays off, or LANGSMITH_HIDE_INPUTS / LANGSMITH_HIDE_OUTPUTS=true hide the text (pilot P6).
 */

export function tracingOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.LANGSMITH_TRACING === "true" && Boolean(env.LANGSMITH_API_KEY);
}

/** Traces go to the "study-tree" project unless .env names another. */
if (tracingOn()) process.env.LANGSMITH_PROJECT ??= "study-tree";

type RunType = "chain" | "retriever" | "llm" | "tool";
type KV = Record<string, unknown>;

/**
 * A step in the trace, named as it appears in LangSmith. inputs/outputs choose what is recorded (never request or reply
 * objects). When tracing is off, the function is returned as it is.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function traced<F extends (...args: any[]) => any>(
  name: string,
  fn: F,
  opts: { runType?: RunType; inputs?: (...args: Parameters<F>) => KV; outputs?: (out: Awaited<ReturnType<F>>) => KV } = {},
): F {
  if (!tracingOn()) return fn;
  // Made per call, so inputs() sees the call's own arguments (LangSmith's own map of them loses their names).
  return ((...args: Parameters<F>) =>
    traceable(fn, {
      name,
      run_type: opts.runType ?? "chain",
      ...(opts.inputs ? { processInputs: () => opts.inputs!(...args) } : {}),
      ...(opts.outputs ? { processOutputs: (out: KV) => opts.outputs!(("outputs" in out && Object.keys(out).length === 1 ? out.outputs : out) as Awaited<ReturnType<F>>) } : {}),
    })(...args)) as unknown as F;
}

/**
 * The Anthropic client, traced when tracing is on. wrapAnthropic covers messages.create and stream, and the beta
 * ones; messages.parse (structured outputs: search terms, the answer check, topic linking) is wrapped here too.
 */
export function tracedClient(client: Anthropic): Anthropic {
  if (!tracingOn()) return client;
  const wrapped = wrapAnthropic(client);
  const parse = client.messages.parse.bind(client.messages);
  // A parsed reply is recorded with its usage, so LangSmith shows the tokens for these calls too.
  (wrapped.messages as { parse: unknown }).parse = traceable(parse, {
    name: "ChatAnthropic",
    run_type: "llm",
    processInputs: (inputs: KV) => {
      const body = (inputs.args as unknown[] | undefined)?.[0] ?? inputs;
      const { output_config: _schema, ...rest } = body as KV;
      return rest;
    },
    processOutputs: (out: KV) => {
      const res = (("outputs" in out ? out.outputs : out) ?? {}) as { parsed_output?: unknown; model?: string; usage?: { input_tokens?: number; output_tokens?: number } };
      return {
        output: res.parsed_output ?? null,
        model: res.model,
        usage_metadata: {
          input_tokens: res.usage?.input_tokens ?? 0,
          output_tokens: res.usage?.output_tokens ?? 0,
          total_tokens: (res.usage?.input_tokens ?? 0) + (res.usage?.output_tokens ?? 0),
        },
      };
    },
  });
  return wrapped;
}
