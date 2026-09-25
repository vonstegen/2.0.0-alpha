# Discord Sync

Dev-conversation capture pipeline: Discord → raw local transcripts → distilled,
dated digests committed here → every harness working on Resonant-OS inherits the
knowledge by reading the repo.

## Layout

| Path | Contents | Committed? |
|------|----------|------------|
| `docs/discord-sync/` | Distilled digests (`YYYY-MM-DD.md`) + this README | Yes |
| `scripts/discord-sync/pull-messages.mjs` | Zero-dep REST reader (Node 18+) | Yes |
| `scripts/discord-sync/channels.json` | Standing channel list: `[{"id": "...", "label": "..."}]` | Yes |
| `scripts/discord-sync/raw/<label>.jsonl` | Full normalized transcripts | **No — local only** |
| `scripts/discord-sync/state/` | Per-channel cursors | **No — local only** |

The privacy boundary is deliberate: raw chat (scheduling chatter, personal
asides) stays on disk; only project-relevant distillate is committed.

## Capture procedure

1. **Pull** (any harness, or cron):
   ```bash
   node scripts/discord-sync/pull-messages.mjs
   ```
   Token resolves from `DISCORD_BOT_TOKEN` env or `~/.hermes/.env`.
   Incremental — only new messages since the last cursor.

2. **Distill** (agent turn): read the new lines in
   `scripts/discord-sync/raw/*.jsonl` since the last digest, then write
   `docs/discord-sync/YYYY-MM-DD.md` containing only project signal:
   - **Decisions** — what was agreed, with who/when
   - **Open questions** — raised but unresolved
   - **Action items** — owner + task
   - **Context** — brief topic summary per thread of discussion

   Omit logistics noise (call scheduling, availability chatter) unless it
   affects the project timeline. Attribute by display name as shown in raw.

3. **Commit** the digest with the day's other docs changes.

## Bot constraints (Discord platform)

- The bot reads only server channels it's invited to, and its own 1:1 DMs.
- Group DMs are unreachable by bots — the team's legacy group DM was migrated
  to a server channel for this reason (2026-09). Its history was backfilled
  once via browser relay and distilled the same way.
