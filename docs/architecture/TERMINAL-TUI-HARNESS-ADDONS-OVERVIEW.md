# Terminal & TUI Harness Add-ons — Current Work Overview

**Status:** Working note (not an ADR). Records where the terminal + TUI harness
work stands and how it maps onto the SDK and the ROS architecture. Issue state
and [Project 2](https://github.com/orgs/ResonantOS/projects/2) remain the
release-planning authority.

**Last updated:** 2026-10-06.

**Branches.** This document lives on `feature/pi-testing-phase` (this worktree,
`pi-phase2/`). The parallel terminal-host track lives on
`r-and-d/terminal-host-current-dev` (the `2.0.0-alpha/` worktree). The two are
being reconciled; see "Two surfaces, one seam" and "Cross-branch note" below.

---

## Purpose

This document explains, in one place:

1. **What we are building** — add-ons that let an external coding harness (Pi,
   Grok Build, and later Claude Code / Codex / Gemini / Hermes / OpenCode) run
   against ResonantOS-granted authority, in a terminal or TUI.
2. **How those add-ons connect to ROS** — the manifest → discovery → install →
   grant → provider-profile → session-projection → process → surface chain.
3. **How we plan to demonstrate the new SDK capabilities** — the
   "build with the SDK" path, the Phase 2 roadmap, and the qualification gate.

It is a narrative overview; the authoritative records are the ADRs and the
phase/findings notes it links to.

---

## What we are building

A **harness add-on** wraps an external coding agent (a CLI or TUI) so that it
runs under ROS authority instead of its own ambient authority. The manifest
declares intent only; the host owns every grant, credential, projection, and
launch decision.

The two harnesses built so far, and the family they represent:

| Add-on | Manifest | Runtime adapter | Credential binding | Provider profile |
| --- | --- | --- | --- | --- |
| **Pi** | `examples/addons/pi-harness.json` (`addon.pi-harness`) | `pi-native-v1` (official `pi` CLI v0.74.2) | `pi.native` → OpenRouter; `pi.native.minimax` → `shared-minimax` | OpenRouter, MiniMax, and `ollama`/`openai-compatible` protocols |
| **Grok Build** | `examples/addons/grok-build.json` (`addon.grok-build`) | `grok-native-v1` (official Grok CLI v1.0.34, `~/.grok/bin/grok`) | `grok-build.native` → `shared-xai` | xAI (OpenAI-compatible, `api.x.ai/v1`) |
| *(future family)* | — | Hermes / OpenCode (existing host lanes), Claude Code, Codex, Gemini CLI | — | per-harness |

The manifest fragments below show the shape. Both are **declarative-only**:
`classification: harness/coding-agent`, `agentRuntime.adapterId`, a
`credentialBinding` name (no secret), `harnessProviderConnection`,
`harnessResources`, and `requestedCapabilities` all authored with
`granted: false`. The `grok-build.json` description is explicit: *"This manifest
grants no authority and carries no secret."*

---

## Two surfaces, one seam

There are two different answers to "where does the TUI render?" — a product
decision, not a technical one:

| Axis | External terminal | Embedded browser TUI |
| --- | --- | --- |
| Branch | `r-and-d/terminal-host-current-dev` | `feature/pi-testing-phase` (this branch) |
| Where the harness runs | A separate, replaceable app — iTerm2 / Ghostty / WezTerm / kitty | A pseudo-TTY owned by the bridge, raw ANSI streamed to the browser over SSE |
| Adapter | 4-operation `TerminalHostAdapterContract` | `startSession()` on a native session service |
| Session model | `RosTerminalSession` state machine | parallel `pi-native` session |
| Events | structured `HarnessRuntimeEvent` + `TerminalTelemetryEvent` | raw ANSI over SSE (`observation` fidelity) |
| Entry | `ros-session attach <id>` with a single-use `SessionBootstrapGrant` | `/pi-native/tui-session` create/input/resize/dispose |

**Decision (working note, 2026-10-04):** external-first. The embedded browser
TUI is a deferred peer surface, not a prerequisite; Step 4 (`launchBootstrap`
env wiring) and Step 5 (TH-6 Pi attach) are scoped to the external terminal
path. Choosing external does not foreclose embedded — the seam is
terminal-agnostic by construction.

**The seam** is the terminal-agnostic part both surfaces share: the authorized
*session environment* — project root, files, skills, credential env name, and
granted capabilities. It is exactly the "authorized runtime environment" the
external track's `ros-session attach` is supposed to fetch, and it is built on
the pi-native side by ADR-041–044.

---

## How a harness add-on connects to ROS

```mermaid
flowchart TD
    M["Manifest (declarative)<br/>classification, agentRuntime,<br/>harnessResources, requestedCapabilities"] --> V["SDK validate + classify<br/>packages/addon-sdk"]
    V --> D["Dynamic discovery + registry<br/>host-owned"]
    D --> I["Install<br/>(grants nothing)"]
    I --> G["Grant capabilities<br/>(explicit consent)"]
    G --> S["System slots<br/>primary-agent / chat-interface"]
    G --> P["Provider profile<br/>host-owned credential"]
    G --> R["harnessResources request"]
    R --> J["Session projection<br/>requested ∩ granted"]
    P --> E["Session environment<br/>secret-in-env only"]
    J --> E
    E --> L["Process launcher<br/>fixed-root, gated"]
    L --> T1["Embedded browser TUI<br/>PTY over SSE"]
    L --> T2["External terminal<br/>4-op adapter + ros-session attach"]
```

The chain, in order:

1. **Manifest** (`examples/addons/*.json`) is descriptive. It requests
   capabilities with `granted: false`, declares a non-secret
   `credentialBinding`, and never carries an endpoint command or a secret.
2. **Validate + classify.** `packages/addon-sdk/` (`validation.ts`,
   `category-registry.ts`, `contracts.ts`) validates the manifest and the six
   classification dimensions below. This is the author-facing SDK surface.
3. **Discover + registry.** The host registry
   (`browser-first/host/harness-registry.mjs`) installs the add-on; install
   grants nothing. Classification-driven **dynamic surface discovery** renders
   the tool-panel and workspace entries — no hard-coded add-on id in the rail.
4. **Grant.** `setGrants` requires explicit `consent`; the host records
   `grantedCapabilities` separately from the manifest's `requestedCapabilities`.
5. **Provider profile.** The host resolves the approved provider profile and
   derives the credential from `Settings → Providers` (session-only), never from
   the manifest.
6. **Resource request → projection.** `harnessResources` requests are turned
   into a bounded **session projection** (requested ∩ granted), with an
   authoritative host-derived project root.
7. **Session environment.** `harness-session-environment.mjs` builds the child
   environment; the credential arrives **only** as a scoped env var (e.g.
   `OPENROUTER_API_KEY`, `XAI_API_KEY`), never argv/manifest/durable state.
8. **Process launcher.** `pi-process-launcher.mjs` / `pi-runtime.mjs` /
   `grok-runtime.mjs` resolve a **fixed-install-root** executable (never ambient
   `PATH`) and launch it (direct exec, no shell for the TUI).
9. **Surface.** The same projected environment reaches either the embedded PTY
   (SSE) or the external terminal (`ros-session attach`).

The full native credential chain (from
`browser-first/host/grok-native-credential-adapter.mjs`):

```
addon identity → approved provider profile → host-derived protocol gate
  → host-owned identity mapping → host-owned env var
  → approved executable → selected model
  → authorized Project/Files projection (host-wired consume → cwd)
  → authorize (binding + grant, host-wired) → secret-free argv + env
```

---

## Core invariants

These are the load-bearing rules; every file above exists to hold them.

**`RESOURCE REQUEST != CAPABILITY GRANT != SESSION PROJECTION`** (ADR-042, and
carried by ADR-043/044):

- **Request** — a manifest declaration of *possible* consumption; never authority.
- **Grant** — host/user authority, expressed through the existing
  `CapabilityGrant` records.
- **Projection** — session-specific material/access (where, which operations,
  for this session). Derived from request + grant + authoritative root, and can
  never widen the grant.

**Six orthogonal dimensions** (ADR-040) — explicitly not conflated:

1. **Classification** — what the add-on *is* (`classification.category` + `subtype`).
2. **Runtime** — how it executes (`runtimeType`).
3. **Surfaces** — where it appears (`surfaces`).
4. **Capabilities** — what authority it requests (`requestedCapabilities`).
5. **System slots** — what ROS role it may occupy (`systemSlots`).
6. **Provider/credential** — what inference/auth resources it needs.

**Host-owned authority.** The runtime kernel is host code, not SDK code. Grants,
credentials, projections, and launch are all resolved by `browser-first/host/`.
First-party implies nothing (ADR-038): Pi and Grok Build use the identical
request/grant/slot path.

**Secrets are session-only.** Provider credentials live in host memory for the
bridge session (Settings → Providers, or process env), never persisted, and cross
into the harness only through a scoped env allowlist.

**Credential delivery preference** (ADR-041): `runtime-adapter` →
`session-environment` → `self-auth`; a durable duplicated secret is not allowed
without a separate approved decision.

---

## What is proven working today

Repository evidence as of this branch:

| Item | Status | Evidence |
| --- | --- | --- |
| Phase 2A — generic resource-request contract | Done | `docs/architecture/ADR-042-generic-harness-resource-request.md` |
| Phase 2B — Project + Files projection | Done | `docs/architecture/ADR-043-generic-harness-resource-projection.md` |
| Phase 2B.1 — operation-level revocation fencing | Done | `harness-resource-projection.mjs` `consume()` |
| Phase 2C — Skills projection | Done | `docs/architecture/ADR-044-generic-harness-skills-projection.md` |
| Phase 2G — qualification gate | Mapped, not yet executed | `docs/architecture/PI-NATIVE-PHASE-2-ROADMAP.md` |
| Interactive Pi TUI session | Proven live | `docs/architecture/PI-NATIVE-TESTING-PHASE-LIVE-FINDINGS.md` |
| Grok Build as a second first-class harness | Proven live | same findings note |
| Full credential chain (canary, no real keys) | Proven | OpenRouter `401 User not found.`; MiniMax `401 authentication_error`; xAI `400 Incorrect API key` |

Highlights from the live findings (2026-10-01):

- **Real Pi TUI over a host-owned PTY** — `POST /pi-native/tui-session` → 200;
  `pi` v0.74.2 spawned; 21 raw-ANSI `pi.tui.data` SSE frames delivered; `cancel`
  → SIGTERM → exit frame; `dispose` refuses later access (403). Credential stayed
  env-only.
- **Dynamic rail discovery for a second add-on** — installing + granting
  `addon.grok-build` renders **both** `Pi` and `Grok Build` tool-panel entries
  with zero rail code and zero hard-coded add-on ids (ADR-040 end to end).
- **Adapter-generic session chain** — `grok-native-v1` reuses the same
  session-environment delivery chain as `pi-native-v1`, differing only in the
  runtime allowlist (`grok-runtime.mjs`), provider map (`xai → XAI_API_KEY`),
  and argv/env builder.

---

## How we plan to demonstrate the SDK capabilities

The "build with the SDK" story is the proof that the SDK's new capabilities are
real and not just types:

> An author writes a declarative harness manifest (`grok-build.json` /
> `pi-harness.json`), validates it with `packages/addon-sdk`, installs it, grants
> its capabilities by consent, picks an approved provider profile + model, and
> the add-on appears in the tool rail and runs a real CLI with a projected
> project/files/skills environment and a session-only credential — in a TUI
> (embedded) or terminal (external).

The concrete plan:

1. **Phase 2G qualification gate** (mapped in
   `PI-NATIVE-PHASE-2-ROADMAP.md`) certifies, together:
   - **TOM-0928-R1** trusted-install identity (exact-loopback, DNS re-resolution,
     redirect refusal, lookalike fail-closed);
   - **TOM-0928-R2** explicit admin-revoke intent (deterministic 4xx, no broad grant);
   - **TOM-0928-R3** upstream-unavailable fail-closed (revoked/unreachable
     upstream makes held authority unusable);
   - held-authority revocation fencing (`CP-B1.3` A–E);
   - cross-harness isolation (`CP-B1.3` F — Session A's projection never
     reusable as Session B);
   - **TOM-0928-R4** Xvfb/headed-Chromium browser acceptance (fails, not skips,
     without a graphical environment);
   - the docs/root-document gate, the security/regression suite, and an
     ancestry/integration check against the SDK review baseline.
2. **External-terminal path** (Step 4 → Step 5) — deliver the projected env into
   the adopted external terminal via `ros-session attach`, then prove TH-6
   (Pi attach) end-to-end: *"adopted iTerm2 + Pi uses memory/skills/credentials."*
3. **Embedded TUI path** (deferred) — later, fold the pi-native session into
   `RosTerminalSession` as the single authority, and bring raw ANSI into the
   structured-event world as `observation` fidelity.

---

## Key files

### Author-facing SDK (this branch)

| Path | Responsibility |
| --- | --- |
| `packages/addon-sdk/src/contracts.ts` | `AddOnSdkManifest`, capabilities, protocols |
| `packages/addon-sdk/src/validation.ts` | `validateAddOnManifest` / `assertValidAddOnManifest` |
| `packages/addon-sdk/src/category-registry.ts` | classification/category registry |
| `packages/addon-sdk/src/harness-resources.ts` | the ADR-042 resource-request contract |
| `packages/addon-sdk/src/registry.ts`, `surface-routing.ts` | registry entry + surface routing |
| `examples/addons/pi-harness.json`, `grok-build.json` | reference harness manifests |

### Host authority (this branch, `browser-first/host/`)

| Path | Responsibility |
| --- | --- |
| `harness-registry.mjs` / `harness-registry-store.mjs` | durable host-owned registry |
| `harness-policy.mjs` / `harness-boundary.mjs` | grants, revocation, session/authz |
| `harness-host-service.mjs` | harness routes + adapter registry |
| `harness-provider-adapter.mjs`, `harness-provider-discovery.mjs`, `harness-credentials.mjs` | provider profiles + credential resolution |
| `harness-resource-projection.mjs`, `harness-skills-projection.mjs`, `harness-session-environment.mjs` | the projection + env seam |
| `pi-native-session-service.mjs`, `pi-native-credential-adapter.mjs`, `pi-native-provider-map.mjs`, `pi-runtime.mjs` | Pi native chain |
| `grok-native-session-service.mjs`, `grok-native-credential-adapter.mjs`, `grok-native-provider-map.mjs`, `grok-runtime.mjs` | Grok native chain |
| `pi-native-tui-host-service.mjs`, `pi-process-launcher.mjs` | embedded TUI (PTY/SSE) + launcher |
| `run-bridge-minimal.mjs` | launcher; wires dispatchers for the two chains |

### Reference notes (this branch)

- `docs/architecture/ADR-039-harness-runtime-provider-profiles.md`
- `docs/architecture/ADR-040-addon-classification-category-discovery.md`
- `docs/architecture/ADR-041-harness-provider-connection.md`
- `docs/architecture/ADR-042-generic-harness-resource-request.md`
- `docs/architecture/ADR-043-generic-harness-resource-projection.md`
- `docs/architecture/ADR-044-generic-harness-skills-projection.md`
- `docs/architecture/PI-NATIVE-PHASE-2-ROADMAP.md`
- `docs/architecture/PI-NATIVE-TESTING-PHASE-LIVE-FINDINGS.md`
- `docs/architecture/PI-NATIVE-TESTING-PHASE-REPORT.md`
- `docs/architecture/TOM-2026-09-28-REQUIREMENTS-TRACEABILITY.md`

---

## Cross-branch note (ADR numbering)

The same topics carry **different ADR numbers** on the two working branches, and
this document lives on only one of them:

| Topic | `feature/pi-testing-phase` (here) | `r-and-d/terminal-host-current-dev` |
| --- | --- | --- |
| Harness runtime category + central provider profiles | ADR-039 | ADR-045 |
| Add-on classification / dynamic discovery | ADR-040 | ADR-046 |
| Generic harness provider connection | ADR-041 | ADR-041 |
| Generic harness resource request | ADR-042 | ADR-042 |
| Resource projection (project/files) | ADR-043 | ADR-043 |
| Skills projection | ADR-044 | ADR-044 |
| Harness category + swappable default agent | *(absent)* | ADR-039 |
| Terminal host adapter contract | *(absent)* | ADR-040 |

The external-terminal contract (its `src/core/terminal-host-contract.ts` and the
headless fixture) exists only on the terminal-host branch; the projection /
skills / credential seam (`harness-resource-projection.mjs`,
`harness-skills-projection.mjs`, `harness-session-environment.mjs`,
`harness-resources.ts`) exists only here. This split is what the reconciliation
must resolve — see below.

---

## Open decisions / follow-ups

1. **External vs embedded terminal** — decided external-first (working note
   2026-10-04); whether embedded is a peer surface or superseded remains open.
2. **Where the seam lives** — carry ADR-041–044 + `harness-resources.ts` into the
   shared branch (or pull pi-phase2 in as authority). The renumber above is the
   collision this resolves.
3. **Session-model unification** — `RosTerminalSession` should be the single
   authority record; the pi-native session service should write to it, not keep
   a parallel concept.
4. **Raw ANSI → structured events** — the embedded SSE stream is `observation`
   fidelity; annotate as such or upgrade via a cooperative-harness wrapper.
5. **GROK_HOME / credential-binding name coupling** — the binding name must match
   `agentRuntime.credentialBinding`; a one-sided rename breaks the gate silently
   (needs a launch-script invariant test).
6. **Headless chat surface for Grok** — `-p --output-format streaming-json`
   (ACP NDJSON) can drive a non-TUI chat adapter once the bridge has a generic
   chat route.
