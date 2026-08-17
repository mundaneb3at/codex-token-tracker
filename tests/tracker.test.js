"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const http = require("node:http");
const { execFileSync } = require("node:child_process");
const test = require("node:test");
const tracker = require("../src/tracker.js");

const projectRoot = path.resolve(__dirname, "..");
const fixtureHome = path.join(__dirname, "fixtures", "codex-home");
const noResetHome = path.join(__dirname, "fixtures", "codex-home-no-reset");
const weeklyPrimaryHome = path.join(__dirname, "fixtures", "codex-home-weekly-primary");
const cliEntry = path.join(projectRoot, "codex-token-tracker.js");

function captureOutput(run) {
  const lines = [];
  const originalLog = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    run();
  } finally {
    console.log = originalLog;
  }
  return lines.join("\n");
}

// Fetches a URL with plain node:http instead of a runtime-dependent global fetch,
// since the CI matrix may run this against an older Node baseline than the browser code needs.
function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = "";
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    }).on("error", reject);
  });
}

test("session labels follow metadata, cwd, user text, then untitled priority", () => {
  const data = tracker.analyze({ dataDir: fixtureHome });
  const labels = new Map(data.sessions.map((session) => [session.id, session.name]));

  assert.equal(labels.get("explicit-title"), "Explicit tracker mission");
  assert.equal(labels.get("cwd-fallback"), "codex-token-tracker");
  assert.equal(labels.get("all-absent"), "(untitled)");

  const userLabel = labels.get("user-fallback");
  assert.equal(userLabel.length, 60);
  assert.equal(userLabel, "This is the first user message and it is deliberately lon...");
});

test("weekly reset is estimated from the observation time and resets_in_seconds", () => {
  const data = tracker.analyze({ dataDir: fixtureHome });

  assert.equal(data.quota.secondary.resetsAt, "2099-01-08T00:00:02.000Z");
  assert.equal(data.quota.secondary.resetSource, "resets_in_seconds estimate");
  assert.equal(data.quota.secondary.resetsInSeconds, 604800);
});

test("missing weekly reset metadata is reported explicitly", () => {
  const output = captureOutput(() => {
    tracker.main(["--quota", "--data-dir=" + noResetHome]);
  });

  assert.match(output, /Weekly: .*reset unknown \(not present in session data\)/);
});

test("a 7-day window in the primary slot is reported as the weekly quota", () => {
  // prolite plans report ONLY the weekly window, in the primary slot
  // (window_minutes 10080, secondary null) - it must not render as "5-hour".
  const data = tracker.analyze({ dataDir: weeklyPrimaryHome });
  assert.equal(data.quota.secondary.usedPercent, 81);
  assert.equal(data.quota.secondary.resetSource, "resets_at");
  assert.equal(data.quota.primary.usedPercent, null);

  const output = captureOutput(() => {
    tracker.main(["--quota", "--data-dir=" + weeklyPrimaryHome]);
  });
  assert.match(output, /Weekly: 81\.0% used \(19\.0% left\)/);
  assert.match(output, /5-hour: unknown used/);
});

test("compact quota preserves one-decimal display resolution", () => {
  const line = tracker.compactQuotaLine({
    quota: {
      available: true,
      planType: "plus",
      primary: { remainingPercent: 11.24, resetsAt: null },
      secondary: { remainingPercent: 83.95, resetsAt: null },
    },
  });

  assert.match(line, /5h 11\.2% left/);
  assert.match(line, /weekly 84\.0% left/);
});

test("report retains existing section headers and renders relabeled sessions", () => {
  const output = captureOutput(() => {
    tracker.main(["--all", "--data-dir=" + fixtureHome]);
  });

  const existingHeaders = [
    "Codex Token Tracker (all)",
    "Generated:",
    "Input:",
    "Cached:",
    "Uncached:",
    "Output:",
    "Reasoning:",
    "Total:",
    "Cache:",
    "Quota:",
    "Recent sessions:",
  ];
  for (const header of existingHeaders) assert.ok(output.includes(header), header);
  assert.match(output, /- Explicit tracker mission \| 80% cached \| 1,150 tokens/);
  assert.match(output, /Weekly: .*2099/);
});

test("CLI entry point runs as a real subprocess against --data-dir", () => {
  // Exercises the actual `node codex-token-tracker.js` path a stranger would run,
  // not just tracker.main() called in-process.
  const output = execFileSync(
    process.execPath,
    [cliEntry, "--all", "--data-dir=" + fixtureHome],
    { encoding: "utf8" }
  );
  assert.match(output, /Codex Token Tracker \(all\)/);
  assert.match(output, /Explicit tracker mission/);
});

test("CODEX_SESSIONS_DIR overrides --data-dir when both are set", () => {
  // Regression test for the bug where an explicit CODEX_SESSIONS_DIR was silently
  // dropped whenever --data-dir/options.dataDir was also passed.
  const otherDataDir = path.join(__dirname, "fixtures", "codex-home-no-reset");
  const previous = process.env.CODEX_SESSIONS_DIR;
  process.env.CODEX_SESSIONS_DIR = path.join(fixtureHome, "sessions");
  try {
    const data = tracker.analyze({ dataDir: otherDataDir });
    const ids = data.sessions.map((s) => s.id).sort();
    // Sessions must come from CODEX_SESSIONS_DIR (fixtureHome), not from
    // otherDataDir/sessions (which holds the unrelated no-reset fixture).
    assert.deepEqual(ids, ["all-absent", "cwd-fallback", "explicit-title", "user-fallback"]);
  } finally {
    if (previous === undefined) delete process.env.CODEX_SESSIONS_DIR;
    else process.env.CODEX_SESSIONS_DIR = previous;
  }
});

test("--serve starts an HTTP server whose /api route returns real JSON (url.parse replacement)", async () => {
  const server = tracker.serve(0, { dataDir: fixtureHome });
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const port = server.address().port;

    const apiRes = await get(`http://127.0.0.1:${port}/api`);
    assert.equal(apiRes.status, 200);
    const data = JSON.parse(apiRes.body);
    assert.equal(data.sessions.some((s) => s.id === "explicit-title"), true);

    const pageRes = await get(`http://127.0.0.1:${port}/`);
    assert.equal(pageRes.status, 200);
    assert.match(pageRes.body, /Codex Token Tracker/);

    // A path with a query string exercises the pathname parsing that url.parse()
    // used to handle - confirms the new URL()-based routing still isolates /api.
    const queryRes = await get(`http://127.0.0.1:${port}/api?scope=today`);
    assert.equal(queryRes.status, 200);
    JSON.parse(queryRes.body);
  } finally {
    server.close();
  }
});
