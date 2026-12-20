import { Client } from "langsmith";
import { traceable } from "langsmith/traceable";

/**
 * R1a (19 Dec 2026): checks the LangSmith key and project, free. Sends one tiny trace ("connection check", output
 * "ok"; no Claude call, no study text) and reads it back.
 *   tsx --env-file-if-exists=../../.env src/tracing-check.ts
 */
if (!process.env.LANGSMITH_API_KEY) {
  console.log("LANGSMITH_API_KEY is not in .env.");
  process.exit(1);
}
const project = process.env.LANGSMITH_PROJECT ?? "study-tree";
const client = new Client();
const started = new Date();
await traceable(async () => "ok", { name: "connection check", project_name: project, client, tracingEnabled: true })();
await client.awaitPendingTraceBatches();
let found = false;
for (let i = 0; i < 10 && !found; i++) {
  await new Promise((r) => setTimeout(r, 1500));
  for await (const run of client.listRuns({ projectName: project, limit: 5 })) {
    if (run.name === "connection check" && new Date(run.start_time ?? 0) >= new Date(started.getTime() - 60_000)) found = true;
  }
}
console.log(found ? `LangSmith works: the test trace is in project "${project}".` : `The trace was sent but not found yet in "${project}". Check the project on smith.langchain.com.`);
if (!found) process.exitCode = 1;
