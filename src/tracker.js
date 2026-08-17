#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const http = require("http");

const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const SESSIONS_DIR = process.env.CODEX_SESSIONS_DIR || path.join(CODEX_HOME, "sessions");
const SESSION_INDEX = path.join(CODEX_HOME, "session_index.jsonl");

function walkJsonl(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJsonl(full, out);
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) out.push(full);
  }
  return out;
}

function readJsonLines(file) {
  try {
    return fs.readFileSync(file, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try { return JSON.parse(line); }
        catch { return null; }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function readSessionNames(sessionIndex = SESSION_INDEX) {
  const names = new Map();
  if (!fs.existsSync(sessionIndex)) return names;
  for (const row of readJsonLines(sessionIndex)) {
    if (row.id && row.thread_name) names.set(row.id, row.thread_name);
  }
  return names;
}

function normalizeLabel(value) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim();
}

function truncateUserLabel(value) {
  const text = normalizeLabel(value);
  return text.length <= 60 ? text : text.slice(0, 57) + "...";
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((item) => contentText(item)).filter(Boolean).join(" ");
  }
  if (!content || typeof content !== "object") return "";
  if (typeof content.text === "string") return content.text;
  if (typeof content.message === "string") return content.message;
  return contentText(content.content);
}

function userMessageText(row) {
  if (!row || !row.payload) return "";
  const payload = row.payload;
  if (row.type === "event_msg" && payload.type === "user_message") {
    return contentText(payload.message || payload.content || payload.text);
  }
  if (row.type === "response_item" && payload.type === "message" && payload.role === "user") {
    return contentText(payload.content);
  }
  return "";
}

function cwdLabel(cwd) {
  const parts = normalizeLabel(cwd).replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

function sessionLabel(session, indexedName) {
  return normalizeLabel(indexedName)
    || normalizeLabel(session.explicitTitle)
    || normalizeLabel(session.instructions)
    || cwdLabel(session.cwd)
    || truncateUserLabel(session.firstUserMessage)
    || "(untitled)";
}

function parseSession(file, names) {
  const rows = readJsonLines(file);
  const session = {
    id: path.basename(file, ".jsonl"),
    name: "(untitled)",
    file,
    cwd: "",
    source: "",
    modelProvider: "",
    explicitTitle: "",
    instructions: "",
    firstUserMessage: "",
    startedAt: null,
    updatedAt: null,
    taskCount: 0,
    tokenEvents: [],
    latestUsage: null,
    latestRateLimits: null,
    latestRateLimitsAt: null,
  };

  for (const row of rows) {
    if (row.timestamp) {
      session.startedAt = session.startedAt || row.timestamp;
      session.updatedAt = row.timestamp;
    }

    if (row.type === "session_meta" && row.payload) {
      const p = row.payload;
      session.id = p.id || session.id;
      session.cwd = p.cwd || session.cwd;
      session.source = p.originator || p.source || session.source;
      session.modelProvider = p.model_provider || session.modelProvider;
      session.explicitTitle = p.title || p.thread_name || p.name || session.explicitTitle;
      session.instructions = contentText(p.instructions) || session.instructions;
      session.startedAt = p.timestamp || session.startedAt;
    }

    if (!session.firstUserMessage) {
      session.firstUserMessage = userMessageText(row);
    }

    if (row.type === "event_msg" && row.payload) {
      if (row.payload.type === "token_count") {
        const info = row.payload.info || null;
        const event = {
          timestamp: row.timestamp,
          info,
          rateLimits: row.payload.rate_limits || null,
        };
        session.tokenEvents.push(event);
        if (event.rateLimits) {
          session.latestRateLimits = event.rateLimits;
          session.latestRateLimitsAt = event.timestamp || session.latestRateLimitsAt;
        }
        if (info && (info.total_token_usage || info.last_token_usage)) {
          session.latestUsage = info.total_token_usage || info.last_token_usage;
        }
      }
      if (row.payload.type === "task_complete") {
        session.taskCount += 1;
      }
    }
  }

  session.name = sessionLabel(session, names.get(session.id));
  return session;
}

function emptyUsage() {
  return {
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
  };
}

function addUsage(a, b) {
  if (!b) return a;
  for (const key of Object.keys(a)) a[key] += Number(b[key] || 0);
  return a;
}

function usageEfficiency(usage) {
  const input = usage.input_tokens || 0;
  if (!input) return 0;
  return (usage.cached_input_tokens || 0) / input;
}

function cacheStats(usage) {
  const input = usage.input_tokens || 0;
  const cached = usage.cached_input_tokens || 0;
  const uncached = Math.max(input - cached, 0);
  const efficiency = usageEfficiency(usage);
  const reusedInput = cached;
  const avoidedFullInput = Math.round(cached * 0.9);
  let health = "No input data yet";
  let note = "Codex has not logged input/cache fields for this scope yet.";

  if (input > 0 && efficiency >= 0.85) {
    health = "Excellent";
    note = "Most repeated context is being reused from cache.";
  } else if (input > 0 && efficiency >= 0.65) {
    health = "Good";
    note = "Caching is helping, but fresh context is still a noticeable chunk.";
  } else if (input > 0 && efficiency >= 0.35) {
    health = "Weak";
    note = "A lot of input is uncached. Keep stable project context in files and avoid repasting it.";
  } else if (input > 0) {
    health = "Cold";
    note = "This looks like mostly fresh context or an older log without detailed cache fields.";
  }

  return { input, cached, uncached, reusedInput, avoidedFullInput, efficiency, health, note };
}

function clamp(n, min, max) {
  return Math.min(Math.max(n, min), max);
}

function percentPoint(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return clamp(n, 0, 100);
}

function unixSecondsToIso(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n * 1000).toISOString();
}

function resetTimestamp(raw, observedAt) {
  const absolute = unixSecondsToIso(raw && raw.resets_at);
  if (absolute) return { resetsAt: absolute, resetSource: "resets_at" };

  const hasRelativeReset = raw && raw.resets_in_seconds !== null && raw.resets_in_seconds !== undefined;
  const seconds = hasRelativeReset ? Number(raw.resets_in_seconds) : NaN;
  const observed = new Date(observedAt || "");
  if (Number.isFinite(seconds) && seconds >= 0 && !Number.isNaN(observed.getTime())) {
    return {
      resetsAt: new Date(observed.getTime() + seconds * 1000).toISOString(),
      resetSource: "resets_in_seconds estimate",
    };
  }
  return { resetsAt: null, resetSource: null };
}

function quotaWindow(raw, label, observedAt) {
  const usedPercent = percentPoint(raw && raw.used_percent);
  const reset = resetTimestamp(raw, observedAt);
  return {
    label,
    usedPercent,
    remainingPercent: usedPercent === null ? null : clamp(100 - usedPercent, 0, 100),
    windowMinutes: Number(raw && raw.window_minutes) || null,
    resetsInSeconds: raw && raw.resets_in_seconds !== null
      && raw.resets_in_seconds !== undefined
      && Number.isFinite(Number(raw.resets_in_seconds))
      ? Number(raw.resets_in_seconds)
      : null,
    resetsAt: reset.resetsAt,
    resetSource: reset.resetSource,
  };
}

function quotaStats(rateLimits, observedAt) {
  // window_minutes beats slot position: some plans (e.g. prolite) report ONLY the
  // 7-day window, and they report it in the primary slot - labeling by slot showed
  // the weekly as "5-hour". >= 2880 min (2 days) counts as the weekly window.
  const rawWindows = [rateLimits && rateLimits.primary, rateLimits && rateLimits.secondary]
    .filter(Boolean);
  const isWeekly = (raw) => Number(raw.window_minutes) >= 2880;
  const hasMinutes = (raw) => Number.isFinite(Number(raw.window_minutes)) && Number(raw.window_minutes) > 0;
  let shortRaw = rawWindows.find((raw) => hasMinutes(raw) && !isWeekly(raw)) || null;
  let weeklyRaw = rawWindows.find((raw) => hasMinutes(raw) && isWeekly(raw)) || null;
  if (!shortRaw && !weeklyRaw) {
    // No window_minutes anywhere: fall back to the original slot semantics.
    shortRaw = rateLimits && rateLimits.primary || null;
    weeklyRaw = rateLimits && rateLimits.secondary || null;
  } else if (!shortRaw) {
    shortRaw = rawWindows.find((raw) => raw !== weeklyRaw) || null;
  } else if (!weeklyRaw) {
    weeklyRaw = rawWindows.find((raw) => raw !== shortRaw) || null;
  }
  return {
    available: Boolean(rateLimits),
    observedAt: observedAt || null,
    limitId: rateLimits && rateLimits.limit_id || null,
    limitName: rateLimits && rateLimits.limit_name || null,
    planType: rateLimits && rateLimits.plan_type || null,
    reachedType: rateLimits && rateLimits.rate_limit_reached_type || null,
    // primary = the short (5-hour-class) window, secondary = the weekly window,
    // regardless of which slot the API used.
    primary: quotaWindow(shortRaw, "5-hour quota", observedAt),
    secondary: quotaWindow(weeklyRaw, "weekly quota", observedAt),
  };
}

function dayKey(iso) {
  if (!iso) return "unknown";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "unknown";
  return d.toLocaleDateString("en-CA");
}

function analyze(options = {}) {
  const codexHome = options.dataDir ? path.resolve(options.dataDir) : CODEX_HOME;
  // ponytail: CODEX_SESSIONS_DIR (when explicitly set) always wins over --data-dir,
  // since an explicit env override is a stronger signal than the data-dir default.
  const sessionsDir = process.env.CODEX_SESSIONS_DIR
    || (options.dataDir ? path.join(codexHome, "sessions") : SESSIONS_DIR);
  const sessionIndex = options.dataDir ? path.join(codexHome, "session_index.jsonl") : SESSION_INDEX;
  const names = readSessionNames(sessionIndex);
  const files = walkJsonl(sessionsDir).sort();
  const sessions = files.map((file) => parseSession(file, names))
    .filter((s) => s.latestUsage || s.tokenEvents.length || s.taskCount);

  const all = emptyUsage();
  const byDay = new Map();
  for (const session of sessions) {
    addUsage(all, session.latestUsage);
    const key = dayKey(session.updatedAt || session.startedAt);
    if (!byDay.has(key)) byDay.set(key, emptyUsage());
    addUsage(byDay.get(key), session.latestUsage);
  }

  const today = dayKey(new Date().toISOString());
  const todayUsage = byDay.get(today) || emptyUsage();

  let latestRateLimitEvent = null;
  for (const session of sessions) {
    if (!session.latestRateLimits) continue;
    const timestamp = session.latestRateLimitsAt || session.updatedAt || session.startedAt;
    if (!latestRateLimitEvent || String(timestamp || "") > String(latestRateLimitEvent.timestamp || "")) {
      latestRateLimitEvent = {
        timestamp,
        rateLimits: session.latestRateLimits,
      };
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    codexHome,
    sessionsDir,
    quota: quotaStats(
      latestRateLimitEvent && latestRateLimitEvent.rateLimits,
      latestRateLimitEvent && latestRateLimitEvent.timestamp
    ),
    totals: {
      all,
      today: todayUsage,
    },
    efficiency: {
      all: usageEfficiency(all),
      today: usageEfficiency(todayUsage),
    },
    cache: {
      all: cacheStats(all),
      today: cacheStats(todayUsage),
    },
    sessions: sessions
      .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")))
      .map((s) => ({
        id: s.id,
        name: s.name,
        file: s.file,
        cwd: s.cwd,
        source: s.source,
        modelProvider: s.modelProvider,
        startedAt: s.startedAt,
        updatedAt: s.updatedAt,
        taskCount: s.taskCount,
        tokenEventCount: s.tokenEvents.length,
        usage: s.latestUsage || emptyUsage(),
        cacheEfficiency: usageEfficiency(s.latestUsage || emptyUsage()),
        cache: cacheStats(s.latestUsage || emptyUsage()),
        rateLimits: s.latestRateLimits,
      })),
  };
}

function fmt(n) {
  return new Intl.NumberFormat("en-US").format(Math.round(n || 0));
}

function pct(n) {
  return `${Math.round((n || 0) * 100)}%`;
}

function pctPoint(n) {
  if (n === null || n === undefined) return "unknown";
  const rounded = Math.round(Number(n) * 10) / 10;
  if (!Number.isFinite(rounded)) return "unknown";
  return `${rounded.toFixed(1)}%`;
}

function localDateTime(iso) {
  if (!iso) return "unknown";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "unknown";
  return d.toLocaleString();
}

function durationFromNow(iso) {
  if (!iso) return "reset unknown (not present in session data)";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "reset unknown (not present in session data)";
  const ms = d.getTime() - Date.now();
  if (ms <= 0) return `reset due now (${localDateTime(iso)})`;
  const totalMinutes = Math.max(1, Math.ceil(ms / 60000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `resets in ${days}d ${hours}h (${localDateTime(iso)})`;
  if (hours > 0) return `resets in ${hours}h ${minutes}m (${localDateTime(iso)})`;
  return `resets in ${minutes}m (${localDateTime(iso)})`;
}

function quotaLine(window) {
  return `${pctPoint(window.usedPercent)} used (${pctPoint(window.remainingPercent)} left) - ${durationFromNow(window.resetsAt)}`;
}

function shortDurationFromNow(iso) {
  if (!iso) return "?";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "?";
  const ms = d.getTime() - Date.now();
  if (ms <= 0) return "now";
  const totalMinutes = Math.max(1, Math.ceil(ms / 60000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function compactQuotaLine(data) {
  if (!data.quota.available) return "Quota: unavailable";
  const five = data.quota.primary;
  const week = data.quota.secondary;
  return [
    `5h ${pctPoint(five.remainingPercent)} left (resets ${shortDurationFromNow(five.resetsAt)})`,
    `weekly ${pctPoint(week.remainingPercent)} left (resets ${shortDurationFromNow(week.resetsAt)})`,
    `plan ${data.quota.planType || "unknown"}`,
  ].join(" | ");
}

function printQuota(data) {
  console.log("Quota:");
  if (!data.quota.available) {
    console.log("No rate-limit data found yet. Start or continue a Codex session until a token_count event is logged.");
    return;
  }
  console.log(`5-hour: ${quotaLine(data.quota.primary)}`);
  console.log(`Weekly: ${quotaLine(data.quota.secondary)}`);
  console.log(`Plan:    ${data.quota.planType || "unknown"} | observed ${localDateTime(data.quota.observedAt)}`);
  if (data.quota.reachedType) console.log(`Limit:   ${data.quota.reachedType}`);
}

function printReport(data, scope) {
  const usage = data.totals[scope];
  const cache = data.cache[scope];
  console.log(`Codex Token Tracker (${scope})`);
  console.log(`Generated: ${data.generatedAt}`);
  console.log(`Input:     ${fmt(usage.input_tokens)}`);
  console.log(`Cached:    ${fmt(usage.cached_input_tokens)} (${pct(data.efficiency[scope])})`);
  console.log(`Uncached:  ${fmt(cache.uncached)}`);
  console.log(`Output:    ${fmt(usage.output_tokens)}`);
  console.log(`Reasoning: ${fmt(usage.reasoning_output_tokens)}`);
  console.log(`Total:     ${fmt(usage.total_tokens)}`);
  console.log(`Cache:     ${cache.health} - ${cache.note}`);
  console.log("");
  printQuota(data);
  console.log("");
  console.log("Recent sessions:");
  for (const s of data.sessions.slice(0, 10)) {
    const u = s.usage;
    console.log(`- ${s.name} | ${pct(s.cacheEfficiency)} cached | ${fmt(u.total_tokens)} tokens | ${s.updatedAt || "unknown"}`);
  }
}

function html() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Codex Token Tracker</title>
  <style>
    :root { color-scheme: dark; --bg:#101116; --panel:#1b1e28; --line:#2c3140; --text:#f2f4f8; --muted:#9ca3b8; --green:#62d394; --yellow:#f4c84f; --red:#ff7777; --cyan:#68d8df; }
    * { box-sizing: border-box; }
    body { margin:0; font:14px/1.45 ui-monospace, SFMono-Regular, Consolas, monospace; background:var(--bg); color:var(--text); }
    header { display:flex; align-items:center; justify-content:space-between; gap:16px; padding:18px 22px; border-bottom:1px solid var(--line); }
    h1 { margin:0; font-size:22px; color:var(--yellow); letter-spacing:0; }
    main { padding:22px; max-width:1180px; margin:0 auto; }
    .muted { color:var(--muted); }
    .live-state { display:flex; align-items:center; justify-content:flex-end; gap:8px; }
    .live-dot { width:9px; height:9px; border-radius:50%; background:var(--green); box-shadow:0 0 10px rgba(98,211,148,.65); }
    .live-dot.stale { background:var(--yellow); box-shadow:none; }
    .live-dot.error { background:var(--red); box-shadow:none; }
    .usage-feed { position:relative; overflow:hidden; margin-bottom:18px; padding:22px; border-color:#35656a; background:linear-gradient(135deg, #15252a 0%, var(--panel) 72%); }
    .usage-feed::after { content:""; position:absolute; width:240px; height:240px; right:-100px; top:-125px; border-radius:50%; background:rgba(104,216,223,.12); pointer-events:none; }
    .usage-feed-row { display:flex; align-items:flex-end; justify-content:space-between; gap:24px; }
    .usage-left { color:var(--green); font-size:64px; line-height:1; font-weight:900; letter-spacing:-.06em; margin-top:10px; }
    .usage-left.warn { color:var(--yellow); }
    .usage-left.danger { color:var(--red); }
    .usage-window { text-align:right; max-width:430px; }
    .usage-window strong { display:block; color:var(--text); font-size:18px; margin-bottom:5px; }
    .quota-track { height:12px; overflow:hidden; margin-top:18px; border-radius:999px; background:#282d3a; }
    .quota-fill { width:0; height:100%; border-radius:inherit; background:var(--green); transition:width .35s ease, background-color .35s ease; }
    .quota-fill.warn { background:var(--yellow); }
    .quota-fill.danger { background:var(--red); }
    .feed-meta { display:flex; justify-content:space-between; gap:20px; margin-top:10px; color:var(--muted); font-size:12px; }
    .grid { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:14px; margin-bottom:18px; }
    .cache-grid { display:grid; grid-template-columns:1.2fr repeat(3,1fr); gap:14px; margin-bottom:18px; }
    .quota-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px; margin-bottom:18px; }
    .card { background:var(--panel); border:1px solid var(--line); border-radius:8px; padding:16px; min-width:0; }
    .label { color:var(--muted); text-transform:uppercase; letter-spacing:.08em; font-size:12px; }
    .value { font-size:34px; font-weight:800; margin-top:8px; white-space:nowrap; }
    .green { color:var(--green); }
    .cyan { color:var(--cyan); }
    .tabs { display:flex; gap:8px; margin:0 0 16px; }
    button { background:#252a38; color:var(--text); border:1px solid var(--line); border-radius:7px; padding:8px 12px; cursor:pointer; font:inherit; }
    button.active { border-color:#3c7b7f; color:var(--cyan); background:#173236; }
    table { width:100%; border-collapse:collapse; background:var(--panel); border:1px solid var(--line); border-radius:8px; overflow:hidden; }
    th, td { padding:10px 12px; border-bottom:1px solid var(--line); text-align:left; vertical-align:top; }
    th { color:var(--muted); font-weight:600; text-transform:uppercase; font-size:12px; letter-spacing:.06em; }
    td.num, th.num { text-align:right; }
    tr:last-child td { border-bottom:0; }
    .bar { height:8px; background:#2a2f3d; border-radius:999px; overflow:hidden; margin-top:5px; }
    .bar > i { display:block; height:100%; background:var(--green); }
    .path { max-width:340px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--muted); }
    @media (max-width: 820px) {
      .grid, .cache-grid, .quota-grid { grid-template-columns:1fr 1fr; }
      .usage-feed-row { align-items:flex-start; flex-direction:column; }
      .usage-left { font-size:52px; }
      .usage-window { text-align:left; }
      .value { font-size:26px; }
      main { padding:14px; }
    }
    @media (max-width: 520px) {
      header { align-items:flex-start; flex-direction:column; }
      .live-state { justify-content:flex-start; }
      .grid, .cache-grid, .quota-grid { grid-template-columns:1fr; }
      .feed-meta { flex-direction:column; gap:3px; }
    }
  </style>
</head>
<body>
  <header>
    <h1>Codex Token Tracker</h1>
    <div class="live-state">
      <span class="live-dot" id="liveDot" aria-hidden="true"></span>
      <span class="muted" id="liveStatus">connecting...</span>
    </div>
  </header>
  <main>
    <section class="card usage-feed" data-testid="usage-feed">
      <div class="usage-feed-row">
        <div>
          <div class="label">Codex Usage Left</div>
          <div class="usage-left" id="usageLeft" data-testid="usage-left" aria-live="polite">--.-%</div>
        </div>
        <div class="usage-window">
          <strong id="usageWindow">waiting for Codex quota data</strong>
          <span class="muted" id="usageReset">reset unknown</span>
        </div>
      </div>
      <div class="quota-track" role="progressbar" aria-label="Codex usage remaining" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" id="quotaTrack">
        <div class="quota-fill" id="quotaFill"></div>
      </div>
      <div class="feed-meta">
        <span id="sourceFreshness">source update pending</span>
        <span>Codex supplies quota %, not a fixed remaining-token count</span>
      </div>
    </section>
    <div class="tabs">
      <button id="todayBtn" class="active">today</button>
      <button id="allBtn">all</button>
    </div>
    <section class="grid">
      <div class="card"><div class="label">Input Tokens</div><div class="value" id="input">0</div></div>
      <div class="card"><div class="label">Cached Input</div><div class="value green" id="cached">0</div></div>
      <div class="card"><div class="label">Cache Efficiency</div><div class="value green" id="eff">0%</div></div>
      <div class="card"><div class="label">Total Tokens</div><div class="value cyan" id="total">0</div></div>
    </section>
    <section class="cache-grid">
      <div class="card">
        <div class="label">Cache Health</div>
        <div class="value green" id="cacheHealth">...</div>
        <div class="muted" id="cacheNote"></div>
      </div>
      <div class="card"><div class="label">Uncached Input</div><div class="value" id="uncached">0</div></div>
      <div class="card"><div class="label">Reused Input</div><div class="value green" id="reused">0</div></div>
      <div class="card"><div class="label">Avoided Full Input</div><div class="value green" id="avoided">0</div></div>
    </section>
    <section class="quota-grid">
      <div class="card">
        <div class="label">5-Hour Quota</div>
        <div class="value cyan" id="quota5h">unknown</div>
        <div class="muted" id="quota5hReset">reset unknown</div>
      </div>
      <div class="card">
        <div class="label">Weekly Quota</div>
        <div class="value cyan" id="quotaWeekly">unknown</div>
        <div class="muted" id="quotaWeeklyReset">reset unknown</div>
      </div>
    </section>
    <section class="card" style="margin-bottom:18px">
      <div class="label">Output / Reasoning</div>
      <div style="display:flex; gap:24px; margin-top:8px; flex-wrap:wrap">
        <div>Output: <strong id="output">0</strong></div>
        <div>Reasoning: <strong id="reasoning">0</strong></div>
        <div class="muted">Data source: <span id="source"></span></div>
      </div>
    </section>
    <table>
      <thead>
        <tr><th>Session</th><th class="num">Cache</th><th class="num">Input</th><th class="num">Total</th><th>Updated</th></tr>
      </thead>
      <tbody id="sessions"></tbody>
    </table>
  </main>
  <script>
    const REFRESH_MS = 5000;
    let scope = "today";
    let latestData = null;
    let refreshTimer = null;
    const nf = new Intl.NumberFormat("en-US");
    const $ = (id) => document.getElementById(id);
    const pct = (n) => Math.round((n || 0) * 100) + "%";
    const pctPoint = (n) => {
      if (n === null || n === undefined || !Number.isFinite(Number(n))) return "unknown";
      return (Math.round(Number(n) * 10) / 10).toFixed(1) + "%";
    };
    const secondsAgo = (iso) => {
      if (!iso) return null;
      const time = new Date(iso).getTime();
      if (!Number.isFinite(time)) return null;
      return Math.max(0, Math.floor((Date.now() - time) / 1000));
    };
    const durationFromNow = (iso) => {
      if (!iso) return "reset unknown (not present in session data)";
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return "reset unknown (not present in session data)";
      const ms = d.getTime() - Date.now();
      if (ms <= 0) return "reset due now (" + d.toLocaleString() + ")";
      const totalMinutes = Math.max(1, Math.ceil(ms / 60000));
      const days = Math.floor(totalMinutes / 1440);
      const hours = Math.floor((totalMinutes % 1440) / 60);
      const minutes = totalMinutes % 60;
      if (days > 0) return "resets in " + days + "d " + hours + "h (" + d.toLocaleString() + ")";
      if (hours > 0) return "resets in " + hours + "h " + minutes + "m (" + d.toLocaleString() + ")";
      return "resets in " + minutes + "m (" + d.toLocaleString() + ")";
    };
    const setScope = (next) => {
      scope = next;
      $("todayBtn").classList.toggle("active", scope === "today");
      $("allBtn").classList.toggle("active", scope === "all");
      if (latestData) render(latestData);
    };
    $("todayBtn").onclick = () => setScope("today");
    $("allBtn").onclick = () => setScope("all");
    const quotaWindows = (data) => [
      { name:"5-hour window", value:data.quota.primary.remainingPercent, reset:data.quota.primary.resetsAt },
      { name:"weekly window", value:data.quota.secondary.remainingPercent, reset:data.quota.secondary.resetsAt },
    ].filter((window) => window.value !== null && window.value !== undefined && Number.isFinite(Number(window.value)));
    const limitingWindow = (data) => quotaWindows(data)
      .sort((a, b) => Number(a.value) - Number(b.value))[0] || null;
    const quotaTone = (remaining) => remaining <= 10 ? "danger" : remaining <= 25 ? "warn" : "";
    function renderQuota(data) {
      const limiting = limitingWindow(data);
      const sourceAge = secondsAgo(data.quota.observedAt);
      const stale = sourceAge === null || sourceAge > 60;

      $("quota5h").textContent = pctPoint(data.quota.primary.remainingPercent) + " left";
      $("quota5hReset").textContent = durationFromNow(data.quota.primary.resetsAt);
      $("quotaWeekly").textContent = pctPoint(data.quota.secondary.remainingPercent) + " left";
      $("quotaWeeklyReset").textContent = durationFromNow(data.quota.secondary.resetsAt);

      if (!limiting) {
        $("usageLeft").textContent = "unknown";
        $("usageLeft").className = "usage-left warn";
        $("usageWindow").textContent = "No current quota percentage in Codex logs";
        $("usageReset").textContent = "Send or receive a Codex message to produce a new quota event";
        $("quotaFill").style.width = "0%";
        $("quotaTrack").setAttribute("aria-valuenow", "0");
        $("sourceFreshness").textContent = "source update unavailable";
        $("liveDot").className = "live-dot stale";
        $("liveStatus").textContent = "waiting for quota data";
        return;
      }

      const remaining = Math.max(0, Math.min(100, Number(limiting.value)));
      const tone = quotaTone(remaining);
      $("usageLeft").textContent = pctPoint(remaining);
      $("usageLeft").className = "usage-left" + (tone ? " " + tone : "");
      $("usageWindow").textContent = "Limiting quota: " + limiting.name;
      $("usageReset").textContent = durationFromNow(limiting.reset);
      $("quotaFill").className = "quota-fill" + (tone ? " " + tone : "");
      $("quotaFill").style.width = remaining + "%";
      $("quotaTrack").setAttribute("aria-valuenow", String(Math.round(remaining * 10) / 10));
      $("sourceFreshness").textContent = sourceAge === null
        ? "Codex source age unknown"
        : "Codex source updated " + sourceAge + "s ago";
      $("liveDot").className = "live-dot" + (stale ? " stale" : "");
      $("liveStatus").textContent = stale
        ? "feed live - Codex source is stale"
        : "live - refreshes every " + (REFRESH_MS / 1000) + "s";
    }
    function render(data) {
      const usage = data.totals[scope];
      const cache = data.cache[scope];
      $("source").textContent = data.sessionsDir;
      $("input").textContent = nf.format(usage.input_tokens || 0);
      $("cached").textContent = nf.format(usage.cached_input_tokens || 0);
      $("eff").textContent = pct(data.efficiency[scope]);
      $("total").textContent = nf.format(usage.total_tokens || 0);
      $("cacheHealth").textContent = cache.health;
      $("cacheNote").textContent = cache.note;
      $("uncached").textContent = nf.format(cache.uncached || 0);
      $("reused").textContent = nf.format(cache.reusedInput || 0);
      $("avoided").textContent = nf.format(cache.avoidedFullInput || 0);
      $("output").textContent = nf.format(usage.output_tokens || 0);
      $("reasoning").textContent = nf.format(usage.reasoning_output_tokens || 0);
      renderQuota(data);
      $("sessions").innerHTML = data.sessions.slice(0, 30).map((s) => {
        const u = s.usage;
        const eff = pct(s.cacheEfficiency);
        return '<tr>' +
          '<td><strong>' + escapeHtml(s.name) + '</strong><div class="path">' + escapeHtml(s.cwd || s.file) + '</div></td>' +
          '<td class="num">' + eff + '<div class="bar"><i style="width:' + eff + '"></i></div></td>' +
          '<td class="num">' + nf.format(u.input_tokens || 0) + '</td>' +
          '<td class="num">' + nf.format(u.total_tokens || 0) + '</td>' +
          '<td>' + (s.updatedAt ? new Date(s.updatedAt).toLocaleString() : "unknown") + '</td>' +
        '</tr>';
      }).join("");
    }
    async function refresh() {
      clearTimeout(refreshTimer);
      try {
        const res = await fetch("/api", { cache:"no-store" });
        if (!res.ok) throw new Error("HTTP " + res.status);
        latestData = await res.json();
        render(latestData);
      } catch (error) {
        $("liveDot").className = "live-dot error";
        $("liveStatus").textContent = "feed disconnected - retrying";
      } finally {
        refreshTimer = setTimeout(refresh, REFRESH_MS);
      }
    }
    function escapeHtml(s) {
      return String(s || "").replace(/[&<>"']/g, (ch) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[ch]));
    }
    refresh();
    setInterval(() => {
      if (latestData) renderQuota(latestData);
    }, 1000);
  </script>
</body>
</html>`;
}

function serve(port, options = {}) {
  const server = http.createServer((req, res) => {
    // ponytail: url.parse() is deprecated (Node docs point to the WHATWG URL API);
    // a fake base is enough since we only ever need req.url's pathname.
    const pathname = new URL(req.url, "http://localhost").pathname;
    if (pathname === "/api") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(analyze(options)));
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html());
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`Codex Token Tracker running at http://127.0.0.1:${port}`);
  });
  return server;
}

function main(argv = process.argv.slice(2)) {
  const args = new Set(argv);
  const intervalArg = argv.find((arg) => arg.startsWith("--interval="));
  const dataDirArg = argv.find((arg) => arg.startsWith("--data-dir="));
  const dataDirIndex = argv.indexOf("--data-dir");
  const options = {
    dataDir: dataDirArg
      ? dataDirArg.slice("--data-dir=".length)
      : dataDirIndex >= 0 ? argv[dataDirIndex + 1] : null,
  };
  if (args.has("--serve")) {
    const portArg = argv.find((arg) => arg.startsWith("--port="));
    return serve(portArg ? Number(portArg.split("=")[1]) : 4269, options);
  } else if (args.has("--json")) {
    console.log(JSON.stringify(analyze(options), null, 2));
  } else if (args.has("--quota")) {
    if (args.has("--watch")) {
      const intervalSeconds = Math.max(5, Number(intervalArg && intervalArg.split("=")[1]) || 60);
      const tick = () => {
        process.stdout.write(`\r${compactQuotaLine(analyze(options)).padEnd(96, " ")}`);
      };
      tick();
      setInterval(tick, intervalSeconds * 1000);
    } else if (args.has("--compact")) {
      console.log(compactQuotaLine(analyze(options)));
    } else {
      printQuota(analyze(options));
    }
  } else {
    printReport(analyze(options), args.has("--all") ? "all" : "today");
  }
  return null;
}

if (require.main === module) {
  main();
}

module.exports = {
  analyze,
  compactQuotaLine,
  main,
  serve,
};
