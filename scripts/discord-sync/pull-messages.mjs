#!/usr/bin/env node
/**
 * pull-messages.mjs — incremental Discord channel reader for the discord-sync pipeline.
 *
 * Pulls new messages from configured channels via the Discord REST API (bot token),
 * appends them to raw JSONL transcripts, and advances per-channel cursors.
 *
 * Raw transcripts and cursors are LOCAL ONLY (gitignored). Distilled digests are
 * written by an agent turn into docs/discord-sync/ — see docs/discord-sync/README.md.
 *
 * Usage:
 *   node scripts/discord-sync/pull-messages.mjs                 # all channels in channels.json
 *   node scripts/discord-sync/pull-messages.mjs --channel <id>:<label>   # one-off, no config edit
 *
 * Token resolution order:
 *   1. DISCORD_BOT_TOKEN env var
 *   2. DISCORD_BOT_TOKEN from ~/.hermes/.env
 *
 * Zero dependencies; requires Node 18+ (global fetch).
 */

import { readFileSync, appendFileSync, mkdirSync, existsSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHANNELS_FILE = join(HERE, "channels.json");
const RAW_DIR = join(HERE, "raw");
const STATE_DIR = join(HERE, "state");
const API = "https://discord.com/api/v10";
const PAGE_LIMIT = 100; // Discord max
const MAX_PAGES_PER_RUN = 50; // safety bound: 5000 msgs/channel/run

function loadToken() {
  if (process.env.DISCORD_BOT_TOKEN?.trim()) return process.env.DISCORD_BOT_TOKEN.trim();
  const envPath = join(homedir(), ".hermes", ".env");
  if (existsSync(envPath)) {
    for (const line of readFileSync(envPath, "utf8").split("\n")) {
      const m = line.match(/^DISCORD_BOT_TOKEN=(.+)$/);
      if (m) return m[1].trim();
    }
  }
  fail("DISCORD_BOT_TOKEN not found in env or ~/.hermes/.env — run the setup wizard first.");
}

function fail(msg) {
  console.error(`pull-messages: ${msg}`);
  process.exit(1);
}

function loadChannels() {
  const cli = process.argv.slice(2);
  const idx = cli.indexOf("--channel");
  if (idx !== -1) {
    const spec = cli[idx + 1] ?? "";
    const [id, label] = spec.split(":");
    if (!id || !label) fail("--channel expects <id>:<label>");
    return [{ id, label }];
  }
  if (!existsSync(CHANNELS_FILE)) fail(`${CHANNELS_FILE} missing — add channels to sync.`);
  const channels = JSON.parse(readFileSync(CHANNELS_FILE, "utf8"));
  if (!Array.isArray(channels) || channels.length === 0) {
    console.log("pull-messages: channels.json is empty, nothing to do.");
    process.exit(0);
  }
  return channels;
}

function readCursor(channelId) {
  const p = join(STATE_DIR, `${channelId}.json`);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8")).last_message_id ?? null;
  } catch {
    return null;
  }
}

function writeCursor(channelId, lastId) {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(
    join(STATE_DIR, `${channelId}.json`),
    JSON.stringify({ last_message_id: lastId, updated_at: new Date().toISOString() }, null, 2) + "\n",
  );
}

async function discordGet(path, token) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(`${API}${path}`, {
      headers: { Authorization: `Bot ${token}`, "User-Agent": "resonant-os-discord-sync (local, 1.0)" },
    });
    if (res.status === 429) {
      const body = await res.json().catch(() => ({}));
      const wait = Math.ceil((body.retry_after ?? 1) * 1000) + 250;
      console.warn(`  rate limited, waiting ${wait}ms`);
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    if (res.status === 401) fail("token rejected (401) — regenerate DISCORD_BOT_TOKEN.");
    if (res.status === 403) fail(`access denied (403) on ${path} — bot not in this channel/guild?`);
    if (!res.ok) fail(`Discord API ${res.status} on ${path}: ${await res.text().catch(() => "")}`);
    return res.json();
  }
  fail("rate limit persisted after 5 attempts");
}

function normalize(m) {
  return {
    id: m.id,
    ts: m.timestamp,
    author: { id: m.author?.id ?? "", name: m.author?.global_name ?? m.author?.username ?? "unknown" },
    content: m.content ?? "",
    edited: m.edited_timestamp != null,
    reply_to: m.message_reference?.message_id ?? null,
    attachments: (m.attachments ?? []).map((a) => a.url),
  };
}

async function pullChannel({ id, label }, token) {
  let after = readCursor(id);
  let pulled = 0;
  let newest = after;
  for (let page = 0; page < MAX_PAGES_PER_RUN; page++) {
    const qs = after ? `?after=${after}&limit=${PAGE_LIMIT}` : `?limit=${PAGE_LIMIT}`;
    const batch = await discordGet(`/channels/${id}/messages${qs}`, token);
    if (!Array.isArray(batch) || batch.length === 0) break;
    // `after` pages arrive newest-first; store ascending for a readable transcript.
    const asc = batch.map(normalize).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    mkdirSync(RAW_DIR, { recursive: true });
    appendFileSync(join(RAW_DIR, `${label}.jsonl`), asc.map((e) => JSON.stringify(e)).join("\n") + "\n");
    pulled += asc.length;
    newest = asc[asc.length - 1].id;
    after = newest;
    if (batch.length < PAGE_LIMIT) break;
  }
  if (newest && newest !== readCursor(id)) writeCursor(id, newest);
  console.log(`  ${label} (${id}): ${pulled} new message(s)`);
  return pulled;
}

const channels = loadChannels();
const token = loadToken();
let total = 0;
for (const ch of channels) total += await pullChannel(ch, token);
console.log(`pull-messages: done, ${total} new message(s) across ${channels.length} channel(s).`);
console.log(`raw transcripts: ${RAW_DIR} (local only — distill into docs/discord-sync/).`);
