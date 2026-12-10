import { useEffect, useState } from "react";
import { HealthResponse } from "@study-tree/contracts";

type Status =
  | { kind: "checking" }
  | { kind: "ok"; health: HealthResponse }
  | { kind: "down"; reason: string };

export function App() {
  const [status, setStatus] = useState<Status>({ kind: "checking" });

  useEffect(() => {
    fetch("/api/health")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setStatus({ kind: "ok", health: HealthResponse.parse(await res.json()) });
      })
      .catch((err: unknown) => {
        setStatus({ kind: "down", reason: err instanceof Error ? err.message : String(err) });
      });
  }, []);

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">Study tree</div>
        <button type="button" className="newchat" disabled>
          + New chat
        </button>
        <p className="muted">Chats arrive in step 2.</p>
      </aside>
      <main className="main">
        <h1>Study tree</h1>
        <p>Skeleton (step 1). The chat, branches and revision page come in the next steps.</p>
        <p role="status" className={`status ${status.kind}`}>
          {status.kind === "checking" && "Checking the server…"}
          {status.kind === "ok" &&
            `Server: ok (${status.health.provider} provider${status.health.model ? `, ${status.health.model}` : ""})`}
          {status.kind === "down" && `Server: not reachable (${status.reason}). Is the API running?`}
        </p>
      </main>
    </div>
  );
}
