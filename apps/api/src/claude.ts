import Anthropic from "@anthropic-ai/sdk";
import {
  AnswerRefusedError,
  ProviderSetupError,
  ShownError,
  type AnswerResult,
  type ChatContext,
  type ChatName,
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

  /** 4a: one short call, low effort, plain JSON back. Any problem: the caller keeps the current name. */
  async nameChat(question: string, answer: string): Promise<ChatName> {
    const res = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: 200,
      output_config: { effort: "low" },
      system: [
        "You name a learner's study notes.",
        'Reply with JSON only, like {"title": "AWS GenAI Developer Pro syllabus", "emoji": "🎓"}.',
        "title: 3 to 6 words, plain words, no quotes, no full stop. emoji: one emoji that fits the topic.",
      ].join(" "),
      messages: [{ role: "user", content: `Question: ${question.slice(0, 1000)}\n\nStart of the answer: ${answer.slice(0, 1500)}` }],
    });
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    return parseChatName(text);
  }

  async keyPoints(_branch: ChatTurn[]): Promise<KeyPointsResult> {
    throw new Error("Key points arrive in step 5.");
  }
}

export function parseChatName(text: string): ChatName {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error("No JSON in the naming reply.");
  const parsed = JSON.parse(json) as { title?: unknown; emoji?: unknown };
  const title = typeof parsed.title === "string" ? parsed.title.replace(/\s+/g, " ").replace(/[."]+$/, "").trim() : "";
  const emoji = typeof parsed.emoji === "string" ? parsed.emoji.trim() : "";
  if (!title || title.length > 80 || !emoji || emoji.length > 16) throw new Error("Unusable naming reply.");
  return { title, emoji };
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
