// snapshot.mjs — Daily Eastern Time static archive builder for tic-tac-ohio.
// Automatically reads your Supabase URL & Publishable Key from ./config.js!
// Safe for public repos: uses ONLY the public Supabase publishable key.
// Also prevents Supabase Free Tier from pausing after 7 days of inactivity.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import "./config.js";

const cfg = globalThis.TTT_CONFIG || {};
const SUPABASE_URL = (process.env.SUPABASE_URL || cfg.SUPABASE_URL || "").trim().replace(/\/+$/, "");
const SUPABASE_KEY = (process.env.SUPABASE_KEY || cfg.SUPABASE_KEY || "").trim();

const OUT_DIR = "archives";
const INDEX_FILE = `${OUT_DIR}/index.json`;
const headers = {
  apikey: SUPABASE_KEY,
  Authorization: `Bearer ${SUPABASE_KEY}`,
  "Content-Type": "application/json"
};

async function rpc(name, body = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`RPC ${name} failed (${res.status}): ${await res.text()}`);
  return res.json();
}

function recentETDays(count = 3) {
  const out = new Set();
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const d = new Date(now - i * 86400 * 1000);
    const et = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric", month: "2-digit", day: "2-digit"
    }).format(d);
    out.add(et);
  }
  return out;
}

if (!SUPABASE_URL || SUPABASE_URL.includes("YOUR_PROJECT_ID") || !SUPABASE_KEY || SUPABASE_KEY.includes("YOUR_SUPABASE")) {
  console.log("config.js not configured yet. Skipping snapshot.");
  process.exit(0);
}

await mkdir(OUT_DIR, { recursive: true });

// 1. Read existing static index so pruned older days are NEVER lost
let existingDays = new Set();
if (existsSync(INDEX_FILE)) {
  try {
    const idx = JSON.parse(await readFile(INDEX_FILE, "utf8"));
    (idx.days || []).forEach(d => existingDays.add(d));
  } catch {}
}

// 2. Ask Supabase which Eastern Time dates currently have finished games
const dbDays = await rpc("get_archive_dates");
const refreshWindow = recentETDays(3); // always refresh today + last 2 days (overlap failsafe)

let written = 0;
for (const day of (Array.isArray(dbDays) ? dbDays : [])) {
  const filePath = `${OUT_DIR}/${day}.json`;
  const needWrite = !existsSync(filePath) || refreshWindow.has(day);
  if (!needWrite) {
    existingDays.add(day);
    continue;
  }

  const dayData = await rpc("get_archive_day", { p_day: day });
  const games = dayData?.games || [];
  if (!games.length) continue;

  // Merge with existing static file if present (safeguard against partial overlaps)
  let merged = games;
  if (existsSync(filePath)) {
    try {
      const prev = JSON.parse(await readFile(filePath, "utf8"));
      const byId = new Map();
      (prev.games || []).forEach(g => byId.set(g.id, g));
      games.forEach(g => byId.set(g.id, g));
      merged = [...byId.values()].sort((a, b) => (a.day_game_no - b.day_game_no) || (a.id - b.id));
    } catch {}
  }

  await writeFile(filePath, JSON.stringify({ day_et: day, games: merged }));
  existingDays.add(day);
  written++;
}

const sortedDays = [...existingDays].sort().reverse();
await writeFile(
  INDEX_FILE,
  JSON.stringify({ days: sortedDays, updated_at: new Date().toISOString() }, null, 2) + "\n"
);

console.log(`Snapshot complete. Updated ${written} day file(s). Total static days: ${sortedDays.length}.`);
