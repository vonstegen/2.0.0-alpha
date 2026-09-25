# Prompt: oh-my-pi-harness (OMP) — Full Documentation Review

**Harness:** `oh-my-pi-harness` (OMP-Harness / OMP)
**Status of this prompt:** ready to run
**Mode:** read-only review — produce a report, do not modify files

## Goal

Perform an evidence-based review of all current ResonantOS planning, roadmap, and
demo documentation, and return a structured report the development team can act
on. Verify the docs are internally consistent and aligned with Tom's
authoritative direction.

## Context — authoritative direction (Tom, 2026-09-16)

Tom's 16 Sep sync report is the current authority. The docs should reflect:

- **One Augmentor** — Manolo's DeepSeek Harness Augmentor is the product and keeps
  the name (imported into `apps/augmentor`, #448).
- **Guardian decided** — ADR-038 (#452): a small deterministic service that can
  only restart or roll back; the Engineer AI advises but holds no recovery
  authority. New ADRs start at 039.
- **SDK at `packages/addon-sdk`** (#441), not `src/sdk/addons`.
- **Node 24.21.0** (#448), not `>=22.13.0`.
- **Privilege split (Tom's §13.2, proposed — pending Manolo's agreement)** — only the parts that hold authority get
  privileges: actuation executor + field classifier, commit broker, credential
  custody, update channel; everything else runs as a first-party public extension.
- **Three decided behaviors** — payment/checkout handoff, named per-destination
  personal-contact disclosure, unrecognised controls human-only (#451).
- **Two-person review on invariant paths (Tom's §13.10)** — a working assumption,
  not yet applied.
- **#444 DeepSeek dispatcher** — the direction changed after the PR opened; settle
  what carries forward (Andrew, open). Do not read the local dispatcher discussion
  as live work.

> **Reviewer note:** this checkout's refs lag `upstream/dev`; the 16 Sep merges
> (#448/#450/#451/#452, `apps/`, `packages/`, ADR-038, Node 24.21.0) are not present
> locally. The two PDFs are the authority for the Context decisions. Do not report
> their local absence as a finding; instead flag any doc that presents the
> superseded state as the current/planned direction.

## Inputs to read

Repository root (absolute): `/Users/andrewjochl/Developer/Projects/resonant-os/2.0.0-alpha`

1. `docs/planning/README.md`
2. `docs/planning/00-project-state-review.md`
3. `docs/planning/01-post-consolidation-architecture-roadmap.md`
4. `docs/planning/02-sdk-dao-governance-roadmap.md`
5. `docs/planning/03-master-implementation-plan.md`
6. `docs/planning/04-roadmap-review.md`
7. `docs/planning/05-tom-report-ros-sdk-demo-and-buildout.md`
8. `docs/planning/06-sdk-demo-test-results.md`
9. `docs/planning/daily/` (`README.md`, `TEMPLATE.md`, `2026-09-16-kickoff.md`, `2026-09-17.md`)
10. `docs/planning/source/` (README + all four source conversions: the two
    2026-09-14 docs and Tom's two 16 Sep PDFs)
11. `examples/sdk-prototype/` (`sdk.mjs`, `run-demo.mjs`, `sdk.test.mjs`,
    `README.md`, and `plugins/augmentor`, `plugins/hello-resonant`,
    `plugins/grok-build`)
12. `prompts/sdk-demo-prompt.md`
13. `docs/README.md` (the "Planning And Future Architecture" section)

Tom's source documents (absolute paths; extract text with `pdftotext -layout`):

- `/Users/andrewjochl/Developer/Projects/resonant-os/discord-chat-docs/Augmentor-Sync-Report 9.16.2026.pdf` — the authority for the Context decisions.
- `/Users/andrewjochl/Developer/Projects/resonant-os/discord-chat-docs/ResonantOS-Settings-for-Manolo.pdf` — optional context: org owner-settings / repository-access hardening (not a roadmap input).

## Review objectives

1. **Alignment with Tom's direction** — do the forward-looking docs (03, 05,
   README, daily) reflect the Context above? Flag anything there that still says
   `src/sdk/addons`, Node `>=22.13.0`, "ADR-001 through ADR-037" as the latest,
   "Guardian/Engineer" as one undifferentiated role (vs ADR-038's Guardian vs
   Engineer AI), or a generic "Augmentor/AI harness layer" (vs Manolo's DeepSeek
   Harness). Treat `00-project-state-review.md` as a dated local snapshot — its
   values describe the checkout, not the current direction.
2. **Consistency** — do 00–06, README, daily, and the prompts agree on timeline
   (~12 weeks, 2026-12-04), phases (0–13), checkpoints (CP-0 … CP-9), revisions
   (R1–R4), and file references?
3. **Stale references** — any "26-week", "2027-03-12", "CP-13", "13 phases",
   "14 checkpoints", "five weeks", "src/sdk/addons", "06-tom-report",
   "05-roadmap-review", "omp-oh-my-pi-plugin-authoring-prompt" (the old prompt
   filename), or links to non-existent files?
4. **Completeness** — owners, dependencies, decision register, risk register, test
   strategy, Definition of Done.
5. **Security soundness** — capability classes, commit boundary, credential
   custody, caller attribution; flag confused-deputy or privilege-escalation risks.
6. **Schedulability** — is the ~12-week timetable realistic?
7. **Actionability** — is each phase/checkpoint objectively verifiable?
8. **Demo correctness** — does `examples/sdk-prototype/` match what the Tom report
   claims (9/9 tests, deny-by-default, prepare-is-not-commit, Augmentor =
   Manolo's DeepSeek Harness, Grok-Build as the third-party build)? Does `06`
   match the Grok-Build results (prototype 9/9, production SDK 41/41, loopback
   PASS, wire path `POST /api/v1/chat/completions`, simulated backend disclosed,
   production dispatcher **not** copied in, `run-with-loopback.mjs` documented,
   worktree `package.json` demo scripts **not** proposed for the PR)?

## Evidence discipline

Label each claim **OBSERVED** (file:line) or **INFERRED**. Do not treat chat
history or the original `.docx`/`.pdf` as authority beyond what you extract.

## Output format

1. **Summary** — one paragraph plus a verdict (Approve / Approve with conditions /
   Reject).
2. **Blocking findings** — each with severity, file:line reference, why it matters,
   and a concrete remediation.
3. **Non-blocking findings** — same fields.
4. **Alignment matrix** — each Context point vs. where (or whether) the docs
   reflect it.
5. **Recommended changes** — concrete, ordered edits.

Keep it under 1,000 words unless a blocking finding needs more detail.

## Do NOT

- Edit, create, or delete any file.
- Cite chat history or the original binaries as authority.
- Weaken any security invariant.

## Out of scope

- Making code or documentation changes (the report recommends; a human applies).
