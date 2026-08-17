#!/usr/bin/env node
"use strict";

const { spawn } = require("child_process");
const path = require("path");
const tracker = require("./tracker.js");

function parseArgs(argv) {
  const opts = {
    intervalSeconds: 60,
    // ponytail: default to wherever this was invoked from, not a hardcoded
    // "..\.." workspace assumption - that only made sense nested one level
    // under a specific private folder layout. --codex-cwd still overrides.
    codexCwd: process.cwd(),
    once: false,
    help: false,
    codexArgs: [],
  };

  let passthrough = false;
  for (const arg of argv) {
    if (passthrough) {
      opts.codexArgs.push(arg);
      continue;
    }
    if (arg === "--") {
      passthrough = true;
    } else if (arg === "--once") {
      opts.once = true;
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg.startsWith("--interval=")) {
      const n = Number(arg.slice("--interval=".length));
      if (Number.isFinite(n)) opts.intervalSeconds = Math.max(5, Math.round(n));
    } else if (arg.startsWith("--codex-cwd=")) {
      opts.codexCwd = path.resolve(arg.slice("--codex-cwd=".length));
    } else {
      opts.codexArgs.push(arg);
    }
  }

  return opts;
}

function printHelp() {
  console.log(`Run Codex with a live quota countdown in the terminal title.

Usage:
  node src/codex-with-quota.js [wrapper options] [-- codex args]

Wrapper options:
  --interval=SECONDS   Title refresh interval, minimum 5 seconds. Default: 60.
  --codex-cwd=PATH     Directory to launch Codex from. Default: current directory.
  --once               Print the current quota line and exit.
  --help               Show this help.

Examples:
  npm run quota:codex
  npm run quota:codex -- --interval=30
  npm run quota:codex -- -- --model gpt-5.5
`);
}

function compactQuotaLine() {
  try {
    return tracker.compactQuotaLine(tracker.analyze()).replace(/\s+/g, " ").trim();
  } catch (err) {
    return `Quota unavailable: ${err && err.message ? err.message : "tracker failed"}`;
  }
}

function safeTitle(text) {
  return String(text)
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

function setTerminalTitle(title) {
  // OSC 0 is supported by Windows Terminal and most modern terminals.
  process.stdout.write(`\x1b]0;${safeTitle(title)}\x07`);
}

function codexCommandName() {
  return process.platform === "win32" ? "codex.cmd" : "codex";
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  printHelp();
  process.exit(0);
}

const quota = () => compactQuotaLine();

if (opts.once) {
  console.log(quota());
  process.exit(0);
}

function updateTitle() {
  setTerminalTitle(`Codex quota | ${quota()}`);
}

updateTitle();
const timer = setInterval(updateTitle, opts.intervalSeconds * 1000);

console.log(`Live quota is in this terminal tab title. Refresh: ${opts.intervalSeconds}s.`);
console.log(`Initial quota: ${quota()}`);

const child = spawn(codexCommandName(), opts.codexArgs, {
  cwd: opts.codexCwd,
  stdio: "inherit",
  env: process.env,
});

child.on("error", (err) => {
  clearInterval(timer);
  setTerminalTitle("Codex quota stopped");
  console.error(`Failed to launch Codex: ${err.message}`);
  process.exit(1);
});

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}

child.on("exit", (code, signal) => {
  clearInterval(timer);
  setTerminalTitle("Codex quota stopped");
  if (signal) process.kill(process.pid, signal);
  process.exit(code || 0);
});
