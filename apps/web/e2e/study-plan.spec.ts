import { expect, test, type Page } from "@playwright/test";

/**
 * R6 Plan my study (20 Dec 2026): the switch, the subject's plan section, asking the coach, a change, approving, today's
 * study, and replanning after missed days. The switch is shared by every test on the one test server, so the coach's
 * routes are stood in for here, as in subject-map.spec.ts; the real routes and the coach are tested on the server
 * (coach-routes.test.ts, coach.test.ts) and the coach itself in the eval (evals/coach-eval.ts).
 */

const day = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const PLAN = {
  days: [
    { date: day(0), minutes: 40, items: [{ kind: "new", topicId: "a", title: "Heart anatomy", minutes: 40 }] },
    { date: day(1), minutes: 50, items: [{ kind: "revise", topicId: "a", title: "Heart anatomy", minutes: 10, round: 1 }, { kind: "new", topicId: "b", title: "Cardiac cycle", minutes: 40 }] },
    { date: day(2), minutes: 0, items: [] },
    { date: day(3), minutes: 40, items: [{ kind: "buffer", minutes: 40, topicIds: [] }] },
  ],
  dropped: [{ id: "c", title: "Blood pressure" }],
  bufferFrom: day(3),
  notes: [],
};

async function standIn(page: Page, opts: { missed?: boolean } = {}) {
  let on = false;
  let saved: Record<string, unknown> | null = opts.missed
    ? { examDate: day(4), minutesPerDay: 40, daysOff: [0], plan: PLAN, summary: "Old plan.", approvedAt: new Date().toISOString(), missed: [{ id: "b", title: "Cardiac cycle", date: day(-1) }] }
    : null;
  let asked: Record<string, unknown> = {};
  const bodies: Record<string, unknown>[] = [];
  const turn = (message: string, status = "waiting") => ({ runId: "r1", status, plan: PLAN, examDate: asked.examDate, minutesPerDay: asked.minutesPerDay, minutesToFitAll: 60, message, usage: { inputTokens: 0, outputTokens: 0, usd: 0, modelCalls: 3 } });

  await page.route("**/api/coach", async (route) => {
    if (route.request().method() === "PUT") on = (route.request().postDataJSON() as { on: boolean }).on;
    await route.fulfill({ json: { on } });
  });
  await page.route("**/api/subjects/*/plan", async (route) => {
    if (route.request().method() === "POST") {
      asked = route.request().postDataJSON() as Record<string, unknown>;
      bodies.push(asked);
      return route.fulfill({ json: turn("Heart anatomy first, then the cardiac cycle. Blood pressure did not fit.") });
    }
    await route.fulfill({ json: { plan: saved, today: day(0) } });
  });
  await page.route("**/api/coach/runs/*", async (route) => {
    const b = route.request().postDataJSON() as { approve?: true; change?: string };
    if (b.change) return route.fulfill({ json: turn(`Changed: ${b.change}`) });
    saved = { examDate: asked.examDate, minutesPerDay: asked.minutesPerDay, daysOff: asked.daysOff, plan: PLAN, summary: "Changed: fewer topics on Monday", approvedAt: new Date().toISOString(), missed: [] };
    await route.fulfill({ json: turn("Saved.", "saved") });
  });
  return bodies;
}

async function subjectWithSyllabus(page: Page, name: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "My books" }).click();
  await page.getByRole("button", { name: "+ Add a subject" }).click();
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill(name);
  await page.getByRole("button", { name: "Add subject" }).click();
  const subject = page.getByRole("region", { name, exact: true });
  await subject.getByRole("button", { name: "+ Add the syllabus" }).click();
  await page.getByLabel("Syllabus text").fill("Unit 1 The heart\nHeart anatomy\nCardiac cycle\nBlood pressure");
  await page.getByRole("button", { name: "Make topics" }).click();
  await expect(subject.getByRole("listitem", { name: "Blood pressure" })).toBeVisible();
  return subject;
}

test("Plan my study: switched on, the coach's plan, a change, approved, today's study", async ({ page }) => {
  const bodies = await standIn(page);
  const subject = await subjectWithSyllabus(page, "Plan physiology");

  // Off at first: no plan on the subject. Switched on in My books, the plan section appears.
  const section = page.getByRole("region", { name: "Study plan for Plan physiology" });
  await expect(section).toHaveCount(0);
  const panel = page.getByRole("region", { name: "Plan my study" });
  await expect(panel).toContainText("about a tenth of a cent");
  await panel.getByRole("checkbox", { name: "On" }).click();
  await expect(section).toContainText("No plan yet");

  await section.getByRole("button", { name: "Plan my study for Plan physiology" }).click();
  const dialog = page.getByRole("dialog", { name: "Plan my study: Plan physiology" });
  await dialog.getByLabel("Exam date").fill(day(4));
  await dialog.getByLabel("Minutes a day").fill("40");
  await dialog.getByRole("checkbox", { name: "Sun" }).check();
  await dialog.getByLabel("Anything the coach should know (optional)").fill("The heart is half the exam.");
  await dialog.getByRole("button", { name: "Make my plan" }).click();
  expect(bodies[0]).toEqual({ examDate: day(4), minutesPerDay: 40, daysOff: [0], note: "The heart is half the exam." });

  // The plan waits for a yes: the coach's words, what did not fit and the minutes that would fit it, the days.
  await expect(dialog.getByLabel("The coach says")).toHaveText("Heart anatomy first, then the cardiac cycle. Blood pressure did not fit.");
  await expect(dialog.getByRole("note")).toContainText("1 topic did not fit before the exam: Blood pressure.");
  await expect(dialog.getByRole("note")).toContainText("All of them fit at 60 minutes a day.");
  const days = dialog.getByRole("list", { name: "Plan by day" });
  await expect(days.getByRole("listitem").filter({ hasText: "Learn Heart anatomy" }).first()).toBeVisible();
  await expect(days).toContainText("Past papers and your weakest topics");
  await expect(days).toContainText("Nothing due: a free day, or catch up.");
  await expect(dialog).toContainText("Nothing is saved until you approve.");

  // A change comes back as a new plan, still waiting.
  await dialog.getByLabel("Or ask for a change").fill("fewer topics on Monday");
  await dialog.getByRole("button", { name: "Ask for the change" }).click();
  await expect(dialog.getByLabel("The coach says")).toHaveText("Changed: fewer topics on Monday");

  await dialog.getByRole("button", { name: "Approve and save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(section).toContainText("40 minutes a day, not on Sun.");
  await expect(section.getByRole("heading", { name: "Today" })).toBeVisible();
  await expect(section.locator(".plan-now")).toContainText("Learn Heart anatomy");
  await expect(section.getByRole("link", { name: "Download for your calendar (.ics)" })).toHaveAttribute("href", /^\/api\/subjects\/[^/]+\/plan\.ics$/);
  // No topic learned yet, so no notes to keep (the notes file itself is tested on the server).
  await expect(section.getByRole("heading", { name: "Notes to keep" })).toHaveCount(0);
  await section.getByRole("button", { name: "See the whole plan (4 days)" }).click();
  await expect(section.locator(".plan-day.plan-today")).toContainText("Today");
  await expect(section).toContainText("Changed: fewer topics on Monday");
  await expect(subject.getByRole("button", { name: "Make a new study plan for Plan physiology" })).toBeVisible();
});

test("Plan my study: missed planned topics, replanned from today", async ({ page }) => {
  const bodies = await standIn(page, { missed: true });
  await subjectWithSyllabus(page, "Missed physiology");
  await page.getByRole("region", { name: "Plan my study" }).getByRole("checkbox", { name: "On" }).click();
  const section = page.getByRole("region", { name: "Study plan for Missed physiology" });
  await expect(section.getByRole("alert")).toContainText("You missed 1 planned topic: Cardiac cycle.");
  await section.getByRole("button", { name: "Replan from today" }).click();
  const dialog = page.getByRole("dialog", { name: "Plan my study: Missed physiology" });
  await expect(dialog.getByLabel("Exam date")).toHaveValue(day(4));
  await expect(dialog.getByLabel("Minutes a day")).toHaveValue("40");
  await expect(dialog.getByRole("checkbox", { name: "Sun" })).toBeChecked();
  await expect(dialog.getByLabel("Anything the coach should know (optional)")).toHaveValue("I missed some planned days. Please replan from today.");
  await dialog.getByRole("button", { name: "Make my plan" }).click();
  await expect(dialog.getByLabel("The coach says")).toBeVisible();
  expect(bodies[0]!.note).toBe("I missed some planned days. Please replan from today.");
});

test("Plan my study: connect Google, put the plan in Google Calendar after a yes, save a topic's notes to Drive", async ({ page }) => {
  await standIn(page, { missed: true });
  let connected = false;
  const sentPlan: unknown[] = [];
  const toDrive: string[] = [];
  await page.route("**/api/google", (route) => route.fulfill({ json: { configured: true, connected, connectedAt: connected ? new Date().toISOString() : null } }));
  await page.route("**/api/subjects/*/google", (route) => route.fulfill({ json: { plan: null, notes: toDrive.map((topicId) => ({ topicId, at: new Date().toISOString(), link: "https://docs.google.com/document/d/x" })) } }));
  await page.route("**/api/subjects/*/plan/to-calendar", (route) => {
    sentPlan.push(1);
    return route.fulfill({ json: { added: 5, of: 5, error: null, link: "https://calendar.google.com/x" } });
  });
  await page.route("**/api/topics/*/notes/to-drive", (route) => {
    toDrive.push(route.request().url().split("/api/topics/")[1]!.split("/")[0]!);
    return route.fulfill({ json: { link: "https://docs.google.com/document/d/x", as: "markdown" } });
  });
  // One topic learned, so it has notes to keep.
  await page.route("**/api/library", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { subjects: { name: string; topics: { title: string; status: string }[] }[] };
    for (const s of body.subjects) for (const t of s.topics) if (s.name === "Google physiology" && t.title === "Heart anatomy") t.status = "taught";
    await route.fulfill({ response: res, json: body });
  });
  await subjectWithSyllabus(page, "Google physiology");
  await page.getByRole("region", { name: "Plan my study" }).getByRole("checkbox", { name: "On" }).click();
  const section = page.getByRole("region", { name: "Study plan for Google physiology" });
  const google = section.getByRole("group", { name: "Google Calendar and Drive" });
  await expect(google.getByRole("link", { name: "Connect Google Calendar and Drive" })).toHaveAttribute("href", "/api/google/connect");
  await expect(section.getByRole("button", { name: /to Google Drive/ })).toHaveCount(0);

  // Connected (as if back from Google): the plan goes to the calendar only after the yes that says what is added.
  connected = true;
  await page.reload();
  await page.getByRole("button", { name: "My books" }).click();
  await google.getByRole("button", { name: "Put this plan in Google Calendar" }).click();
  const confirm = google.getByRole("group", { name: "Add the plan to Google Calendar" });
  await expect(confirm).toContainText("This adds 4 all-day events to your main Google Calendar");
  await expect(confirm).toContainText("They show as free, with no reminders.");
  expect(sentPlan).toHaveLength(0);
  await confirm.getByRole("button", { name: "Cancel" }).click();
  expect(sentPlan).toHaveLength(0);
  await google.getByRole("button", { name: "Put this plan in Google Calendar" }).click();
  await confirm.getByRole("button", { name: "Yes, add 4 events" }).click();
  await expect(google.getByRole("status")).toHaveText("Added 5 events to your Google Calendar.");
  expect(sentPlan).toHaveLength(1);

  // A learned topic's notes to Drive.
  await section.getByRole("button", { name: "Save the notes of Heart anatomy to Google Drive" }).click();
  await expect(section.getByRole("link", { name: "Open in Drive" })).toHaveAttribute("href", "https://docs.google.com/document/d/x");
  await expect(section.getByRole("button", { name: "Save again the notes of Heart anatomy to Google Drive" })).toBeVisible();
});
