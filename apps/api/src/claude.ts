import Anthropic from "@anthropic-ai/sdk";
import {
  AnswerRefusedError,
  ProviderSetupError,
  ShownError,
  type AnswerResult,
  type ChatContext,
  type ChatProvider,
  type ChatTurn,
  type Effort,
  type KeyPointsResult,
} from "./provider.ts";

/**
 * Claude through the official SDK. Credentials come from the environment:
 * ANTHROPIC_API_KEY in .env, or an `ant auth login` profile. Never from the browser.
 */
export class ClaudeProvider implements ChatProvider {
  readonly name = "claude" as const;
  readonly model: string;
  private readonly effort: Effort;
  private readonly client = new Anthropic();

  constructor(opts: { model: string; effort: Effort }) {
    this.model = opts.model;
    this.effort = opts.effort;
  }

  async *streamAnswer(context: ChatContext, signal: AbortSignal): AsyncGenerator<string, AnswerResult> {
    try {
      return yield* this.stream(context, signal);
    } catch (err) {
      if (isAuthProblem(err)) {
        throw new ProviderSetupError(
          "Claude is not signed in. Run `ant auth login` (or set ANTHROPIC_API_KEY in .env), then restart the server.",
        );
      }
      const shown = plainApiProblem(err);
      if (shown) throw new ShownError(shown);
      throw err;
    }
  }

  private async *stream(context: ChatContext, signal: AbortSignal): AsyncGenerator<string, AnswerResult> {
    const stream = this.client.beta.messages.stream(
      {
        model: this.model,
        max_tokens: 16000,
        system: context.system,
        messages: context.turns,
        output_config: { effort: this.effort },
        // If a safety check declines the request, the API retries it on a fallback model chosen by category.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      },
      { signal },
    );

    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        yield event.delta.text;
      }
    }

    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") {
      throw new AnswerRefusedError("Claude declined to answer this. Try asking it another way.");
    }
    return {
      model: final.model,
      inputTokens: final.usage.input_tokens,
      outputTokens: final.usage.output_tokens,
    };
  }

  async keyPoints(_branch: ChatTurn[]): Promise<KeyPointsResult> {
    throw new Error("Key points arrive in step 5.");
  }
}

function isAuthProblem(err: unknown): boolean {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return true;
  return err instanceof Error && /Could not resolve authentication/i.test(err.message);
}

/** Turns API problems the learner can act on into a plain message. Anything else stays a server-log error. */
function plainApiProblem(err: unknown): string | null {
  if (!(err instanceof Anthropic.APIError)) return null;
  if (/credit balance is too low/i.test(err.message)) {
    return "Your Claude Console account has no credits left. Add credits in Console → Plans & Billing, then ask again.";
  }
  if (err.status === 429) return "Too many requests to Claude just now. Wait a minute and ask again.";
  if (err.status === 529 || err.status === 503) return "Claude is busy right now. Try again in a minute.";
  return null;
}
