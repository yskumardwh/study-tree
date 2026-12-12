// Builds src/icons.json: a small chosen set of Lucide icons (ISC licence, https://lucide.dev/license),
// shared by diagrams and picture blocks (12 Dec). Run: node scripts/icons.mjs
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const all = require("@iconify-json/lucide/icons.json");

/** Our name -> Lucide name. Claude picks from our names. */
export const PICK = {
  user: "user", users: "users", team: "users-round", browser: "app-window", phone: "smartphone", laptop: "laptop",
  server: "server", database: "database", cloud: "cloud", container: "container", box: "box", network: "network",
  api: "plug", code: "code", terminal: "square-terminal", file: "file-text", folder: "folder", git: "git-branch",
  build: "hammer", deploy: "rocket", pipeline: "workflow", settings: "settings", tool: "wrench", package: "package",
  test: "flask-conical", check: "circle-check", cross: "circle-x", bug: "bug", warning: "triangle-exclamation-point", shield: "shield-check",
  lock: "lock", key: "key-round", eye: "eye", search: "search", filter: "filter", list: "list-checks",
  clock: "clock", timer: "timer", speed: "gauge", chart: "chart-column", trend: "trending-up", money: "wallet",
  mail: "mail", message: "message-square", bell: "bell", calendar: "calendar", book: "book-open", idea: "lightbulb",
  brain: "brain", target: "target", flag: "flag", star: "star", heart: "heart", home: "house",
  layers: "layers", puzzle: "puzzle", link: "link", refresh: "refresh-cw", repeat: "repeat", arrow: "arrow-right",
  play: "play", stop: "circle-stop", pause: "pause", upload: "upload", download: "download", trash: "trash",
  robot: "bot", sparkles: "sparkles", globe: "globe", map: "map", route: "route", scale: "scale",
  question: "circle-question-mark", info: "info", camera: "camera", monitor: "monitor", cpu: "cpu", hard: "hard-drive",
};

const icons = {};
const missing = [];
for (const [ours, lucide] of Object.entries(PICK)) {
  const icon = all.icons[lucide];
  if (icon) icons[ours] = { body: icon.body };
  else missing.push(`${ours} -> ${lucide}`);
}
if (missing.length) {
  console.error("Missing in Lucide:", missing.join(", "));
  process.exit(1);
}
const out = { prefix: "st", width: all.width ?? 24, height: all.height ?? 24, icons };
fs.writeFileSync(new URL("../src/icons.json", import.meta.url), JSON.stringify(out));
console.log(`Wrote ${Object.keys(icons).length} icons.`);
