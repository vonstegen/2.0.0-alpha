# ResonantOS Workbench

Personal visualization artifacts for understanding the project. Not part of the
runtime — purely for the human eye.

Three n8n workflows live in `n8n/`:

| File                              | What it shows                                          |
| --------------------------------- | ------------------------------------------------------ |
| `n8n/addon-sdk-architecture.json` | The SDK's public-module pipeline (architecture map)    |
| `n8n/sdk-demo-walkthrough.json`   | The SDK demo end-to-end (Augmentor + Grok-Build)       |
| `n8n/sdk-buildout-status.json`    | Where we are / what's left to build (status + roadmap) |

## n8n — Add-on SDK Architecture Map

File: `n8n/addon-sdk-architecture.json`

A single workflow that walks an add-on manifest through every public module of
`@resonantos/addon-sdk` and shows how the host runtime + reference add-ons
consume it. Pure visualization — no SDK code is executed, just stamped through
typed `Code` nodes that mirror the SDK's API shape.

### What the canvas shows

| Node group              | What it represents                          | SDK module                           |
| ----------------------- | ------------------------------------------- | ------------------------------------ |
| `▶ Manual Trigger`      | Walk a manifest through the pipeline        | —                                    |
| `📦 Add-on Manifest`    | An authored `AddOnSdkManifest`              | —                                    |
| `📜 contracts.ts`       | Capability list, types                      | `src/contracts.ts`                   |
| `✅ validation.ts`      | `validateAddOnManifest` gate                | `src/validation.ts`                  |
| `🧪 isolation.ts`       | `buildWorkerKey`, isolation check           | `src/isolation.ts`                   |
| `🛠 native-tools.ts`     | Native vs addon tool classification         | `src/native-tools.ts`                |
| `Δ permission-diff.ts`  | Capability delta between versions           | `src/permission-diff.ts`             |
| `🔀 Validation Gate`    | Pass / fail branch                          | —                                    |
| `⚠ Diagnostics`         | Validation failure surface                  | —                                    |
| `🗂 registry.ts`         | `createAddOnRegistryEntry`                  | `src/registry.ts`                    |
| `🧭 surface-routing.ts` | Dock + rail routes                          | `src/surface-routing.ts`             |
| `🏛 architecture.ts`     | ROS vocabulary + G0 invariant               | `src/architecture.ts`                |
| `🖥 Host Runtime`        | Out-of-SDK enforcement layer                | `browser-first/host/*`, `src/core/*` |
| `🔌 Reference Add-ons`  | `addon.deepseek-harness`, `addon.agentzero` | ADR-056                              |
| `🏁 Pipeline Summary`   | End-to-end view of one manifest             | —                                    |

### Import into your n8n cloud account

1. Sign in to https://app.n8n.cloud
2. **Workflows → New → Import from File…**
3. Select `n8n/addon-sdk-architecture.json`
4. Open the imported workflow
5. Click **▶ Manual Trigger** → **Execute Workflow**
6. Inspect each node's output to walk the SDK pipeline

### Editing the visualization

Each `Code` node carries a header comment naming the SDK file it represents.
Update the manifest example in `📦 Add-on Manifest` to see how validation,
permission-diff, and surface-routing react to different shapes.

### Out of scope

- No live SDK calls — `Code` nodes mirror the public API shape but don't import
  the package.
- No live host — `🖥 Host Runtime` is a labeled placeholder representing
  `browser-first/host/*` + `src/core/*` per ADR-055 §7.
- Not wired into CI; this is a personal workbench file.

## n8n — SDK Demo Walkthrough

File: `n8n/sdk-demo-walkthrough.json`

A single workflow that walks the prototype SDK demo
(`examples/sdk-prototype/`) from the preinstalled **Augmentor** (Manolo's
DeepSeek Harness) and the agent-built **Grok-Build** third-party add-on through
the capability model, validation, prepare/propose/commit boundary, the
host-mediated loopback, and the test results. Pure visualization — no SDK code
is executed.

| Node                            | What it represents                               | Source                                 |
| ------------------------------- | ------------------------------------------------ | -------------------------------------- |
| `🎯 Demo Overview`              | What the demo is + the three run commands        | `examples/sdk-prototype/`              |
| `📦 Augmentor Manifest`         | Preinstalled first-party add-on                  | `plugins/augmentor/plugin.json`        |
| `📦 Grok-Build Manifest`        | Agent-built third-party add-on                   | `plugins/grok-build/plugin.json`       |
| `🧩 Capability Model`           | Public / Privileged / Core-only, deny-by-default | —                                      |
| `✅ Manifest Validation`        | `validateAddOnManifest` → 0 errors               | `packages/addon-sdk/src/validation.ts` |
| `🧭 Prepare / Propose / Commit` | Prepare-not-commit boundary                      | `sdk-demo-prompt.md`                   |
| `🔌 Host-Mediated Loopback`     | `127.0.0.1:3080`, OpenAI-compat wire format      | `examples/grok-build-demo/`            |
| `🧪 Test Results`               | 9/9 prototype + 41/41 SDK + 4/4 loopback         | `06-sdk-demo-test-results.md`          |
| `🏁 Demo Summary`               | Validated; demo date pending Tom's review        | `05-tom-report-…md`                    |

## n8n — SDK Buildout Status & Roadmap

File: `n8n/sdk-buildout-status.json`

A single workflow that turns `docs/planning/03-master-implementation-plan.md`
into a visual "where we are / what's left to build" map: already-built vs.
genuinely-remaining scope, revisions R1–R4, the 0–13 phase model, checkpoints
CP-0…CP-9, the master checklist, and the critical path. Pure visualization.

| Node                       | What it represents                     | Plan section |
| -------------------------- | -------------------------------------- | ------------ |
| `🏁 Executive Summary`     | ~80–85% SDK / ~55–65% platform verdict | §3           |
| `🟢 Already Built`         | The 10 things already done             | §3.2         |
| `🟡 Genuinely Remaining`   | The 4 real remaining work items        | §3.3         |
| `📅 Revisions R1–R4`       | R1 in-scope; R2–R4 undecided           | §3.4 / §5    |
| `🧭 Phase Model 0–13`      | Build state per phase                  | §4           |
| `🚩 Checkpoints CP-0…CP-9` | Dated milestones                       | §6           |
| `✅ Master Checklist`      | Done vs. to-do per phase               | §7           |
| `🎯 Critical Path`         | R1 → R2 → R3 → R4 + parallel tracks    | §5           |
| `📊 Status Summary`        | Where we are + next checkpoint         | —            |
