import type { ProviderName } from "@study-tree/contracts";

/**
 * The only door to an AI model. The app never calls a provider SDK directly,
 * so Claude, OpenAI, bring-your-own-key or "Sign in with ChatGPT" can be added
 * later without touching the rest of the code (proposal 3d).
 */
export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ChatContext {
  system: string;
  turns: ChatTurn[];
}

export interface KeyPointsResult {
  points: string[];
  topic: string;
}

export interface ChatProvider {
  readonly name: ProviderName;
  readonly model: string | null;
  streamAnswer(context: ChatContext): AsyncIterable<string>;
  keyPoints(branch: ChatTurn[]): Promise<KeyPointsResult>;
}

/** Fixed answers: free, instant and the same every run. Used by tests and by default in step 1. */
export class FakeProvider implements ChatProvider {
  readonly name = "fake" as const;
  readonly model = null;

  async *streamAnswer(context: ChatContext): AsyncIterable<string> {
    const last = context.turns.at(-1)?.content ?? "";
    const words = `Fake answer to: ${last}`.split(" ");
    for (const [i, word] of words.entries()) {
      yield i === 0 ? word : ` ${word}`;
    }
  }

  async keyPoints(branch: ChatTurn[]): Promise<KeyPointsResult> {
    return {
      points: [`This branch had ${branch.length} messages.`, "Fake point two.", "Fake point three."],
      topic: "Fake topic",
    };
  }
}

export function createProvider(env: NodeJS.ProcessEnv): ChatProvider {
  const name = env.PROVIDER ?? "fake";
  if (name === "fake") return new FakeProvider();
  if (name === "claude") {
    throw new Error("PROVIDER=claude arrives in step 2. Use PROVIDER=fake for now.");
  }
  throw new Error(`Unknown PROVIDER "${name}". Use "fake" or "claude".`);
}
