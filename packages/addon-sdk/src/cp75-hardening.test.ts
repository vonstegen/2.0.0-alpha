// Intent citation: docs/architecture/ADR-018-addon-sdk-v0.md
// Intent citation: docs/architecture/resonantos-browser-architecture/CP75-PHASE75-CONTINUATION.md
//
// Canonical-package tests for the migrated CP-7.5 hardening (7.5.1-7.5.4),
// importing the canonical modules directly (NOT the src/sdk/addons/* shims).
// Covers: exact 15-capability set, version enforcement, rejected primary-agent
// pin absence + capability-gate, manifest signing, runtime blocks, and
// cross-manifest collision detection.

import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { AddOnManifest } from "../../../src/core/contracts";
import { ADDON_CAPABILITIES } from "./contracts";
import {
  canonicalizeManifestBody,
  signManifest,
  validateAddOnManifest,
  verifyManifestSignature,
} from "./validation";
import { createAddOnRegistrySnapshot, detectRegistryIdCollisions } from "./registry";
import { createRosHarnessMenu, createShellRailMenus, ROS_HARNESS_MENU_ID } from "./surface-routing";
import { G0_HARNESS_TOOL_CATALOG } from "./architecture";

const baseManifest = (overrides: Record<string, unknown> = {}): AddOnManifest => ({
  id: "addon.cp75-test",
  name: "CP-7.5 Test",
  version: "0.1.0",
  publisher: "resonantos-testing",
  author: "Resonant Alpha",
  category: "tool",
  description: "CP-7.5 canonical hardening smoke test.",
  runtimeType: "local-service",
  surfaces: [{ id: "main", label: "Main", description: "Main surface.", type: "page" }],
  requestedCapabilities: [
    { capability: "network", granted: false, scope: "shared", revocationBehavior: "hard-stop" },
  ],
  providerRequirements: { sharedProfiles: [], supportsPrivateCredentials: false },
  archiveIntegration: { readScopes: [], intakeWriteScopes: [], canRequestIngest: false, canWriteKnowledgePages: false },
  health: { strategy: "ready" },
  installHooks: {},
  sdkVersion: "2.0.x",
  compatibility: { shellVersion: "^2.0.0-beta.1", platforms: ["darwin"] },
  ...overrides,
} as AddOnManifest);

describe("ADDON_CAPABILITIES exact set (U1)", () => {
  it("preserves the canonical 15-capability set including channel.send / channel.account-write", () => {
    expect([...ADDON_CAPABILITIES].sort()).toEqual([
      "agent-delegation",
      "archive-intake-write",
      "archive-read",
      "browser-control",
      "channel.account-write",
      "channel.send",
      "chat-interface",
      "device-integration",
      "filesystem",
      "memory-provider",
      "network",
      "notifications",
      "providers",
      "shell",
      "ui-embedding",
    ]);
    expect(ADDON_CAPABILITIES).toContain("channel.send");
    expect(ADDON_CAPABILITIES).toContain("channel.account-write");
  });
});

describe("CP-7.5.2 version enforcement", () => {
  const RUNTIME_SHELL = "2.0.0-beta.1";
  it("accepts beta.1, beta.2, and stable 2.0.0 against the bundled ^2.0.0-beta.1 range", () => {
    for (const runtime of ["2.0.0-beta.1", "2.0.0-beta.2", "2.0.0"]) {
      const result = validateAddOnManifest(
        baseManifest({ compatibility: { shellVersion: "^2.0.0-beta.1", platforms: ["darwin"] } }),
        { runtimeShellVersion: runtime },
      );
      const mismatch = result.issues.find(
        (i) => i.code === "manifest-version-mismatch" && i.path === "compatibility.shellVersion",
      );
      expect(mismatch, `runtime shell ${runtime} should satisfy ^2.0.0-beta.1`).toBeUndefined();
    }
  });

  it("rejects a malformed shellVersion range (the 'banana' case)", () => {
    const result = validateAddOnManifest(
      baseManifest({ compatibility: { shellVersion: "banana", platforms: ["darwin"] } }),
      { runtimeShellVersion: RUNTIME_SHELL },
    );
    expect(result.valid).toBe(false);
    const invalid = result.issues.find((i) => i.code === "manifest-version-range-invalid");
    expect(invalid?.path).toBe("compatibility.shellVersion");
    expect(invalid?.message).toContain("banana");
  });

  it("rejects an incompatible shellVersion range", () => {
    const result = validateAddOnManifest(
      baseManifest({ compatibility: { shellVersion: "99.0.0", platforms: ["darwin"] } }),
      { runtimeShellVersion: RUNTIME_SHELL },
    );
    expect(result.valid).toBe(false);
    expect(result.issues.find((i) => i.code === "manifest-version-mismatch")?.path).toBe(
      "compatibility.shellVersion",
    );
  });

  it("rejects a missing sdkVersion", () => {
    const m = baseManifest();
    delete (m as unknown as Record<string, unknown>).sdkVersion;
    const result = validateAddOnManifest(m, { runtimeShellVersion: RUNTIME_SHELL });
    expect(
      result.issues.find((i) => i.code === "manifest-version-range-invalid" && i.path === "sdkVersion"),
    ).toBeDefined();
  });
});

describe("primary-agent slot (U4: rejected pin absent, capability-gate retained)", () => {
  const systemSlots = [
    { id: "primary-agent", role: "default-provider", replaceable: false },
  ];

  it("rejects a primary-agent claim that does not declare agent-delegation", () => {
    const result = validateAddOnManifest(
      baseManifest({ systemSlots }),
      { runtimeShellVersion: "2.0.0-beta.1" },
    );
    expect(result.valid).toBe(false);
    expect(result.issues.find((i) => i.code === "system-slot-undeclared-capability")).toBeDefined();
  });

  it("accepts a primary-agent claim that declares agent-delegation", () => {
    const result = validateAddOnManifest(
      baseManifest({
        systemSlots,
        requestedCapabilities: [
          { capability: "agent-delegation", granted: false, scope: "shared", revocationBehavior: "hard-stop" },
        ],
      }),
      { runtimeShellVersion: "2.0.0-beta.1" },
    );
    expect(result.issues.find((i) => i.code === "system-slot-undeclared-capability")).toBeUndefined();
    expect(result.valid).toBe(true);
  });

  it("never emits the rejected system-slot-reserved occupation-pin error", () => {
    // The unconditional "primary-agent is permanently occupied" check was the
    // rejected ADR-053/D-9 pin. It must not exist in the canonical validator.
    for (const requested of [
      [{ capability: "agent-delegation", granted: false, scope: "shared", revocationBehavior: "hard-stop" }],
      [],
    ]) {
      const result = validateAddOnManifest(
        baseManifest({ systemSlots, requestedCapabilities: requested }),
        { runtimeShellVersion: "2.0.0-beta.1" },
      );
      expect(result.issues.find((i) => i.code === "system-slot-reserved")).toBeUndefined();
    }
  });
});

describe("CP-7.5.1 manifest signing", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const PUBLIC_KEY_JWK = JSON.stringify(publicKey.export({ format: "jwk" }));

  const verifiedManifest = () =>
    baseManifest({
      provenance: { tier: "curated-signed", verificationState: "verified", signed: true, signer: "test" },
    });

  it("accepts a verified manifest whose ed25519 signature verifies", () => {
    const manifest = verifiedManifest();
    const signature = signManifest(manifest, privateKey);
    const signed = {
      ...manifest,
      manifestSignature: { algorithm: "ed25519", publicKey: PUBLIC_KEY_JWK, signature },
    };
    const result = validateAddOnManifest(signed, { runtimeShellVersion: "2.0.0-beta.1" });
    expect(result.valid).toBe(true);
    expect(result.issues.some((i) => i.code === "manifest-signature-invalid")).toBe(false);
  });

  it("rejects a verified manifest whose body was tampered with after signing", () => {
    const manifest = verifiedManifest();
    const signature = signManifest(manifest, privateKey);
    const tampered = {
      ...manifest,
      name: "Tampered",
      manifestSignature: { algorithm: "ed25519", publicKey: PUBLIC_KEY_JWK, signature },
    };
    const result = validateAddOnManifest(tampered, { runtimeShellVersion: "2.0.0-beta.1" });
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.code === "manifest-signature-invalid")).toBe(true);
  });

  it("rejects a verified manifest that omits manifestSignature", () => {
    const result = validateAddOnManifest(verifiedManifest(), { runtimeShellVersion: "2.0.0-beta.1" });
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.code === "manifest-signature-missing")).toBe(true);
  });

  it("does not require a signature when verificationState is unverified", () => {
    const unverified = baseManifest({
      provenance: { tier: "sideloaded-unverified", verificationState: "unverified", signed: false },
    });
    const result = validateAddOnManifest(unverified, { runtimeShellVersion: "2.0.0-beta.1" });
    expect(result.issues.some((i) => i.code === "manifest-signature-missing")).toBe(false);
    expect(result.issues.some((i) => i.code === "manifest-signature-invalid")).toBe(false);
  });

  it("canonicalizeManifestBody sorts keys recursively and strips manifestSignature", () => {
    const out = canonicalizeManifestBody({
      b: 1,
      a: { d: 4, c: { z: 26, a: 1 } },
      manifestSignature: { algorithm: "ed25519", publicKey: "x", signature: "y" },
    });
    expect(out).toBe(JSON.stringify({ a: { c: { a: 1, z: 26 }, d: 4 }, b: 1 }));
  });

  it("verifyManifestSignature validates signature bytes and rejects bad algorithm/key", () => {
    const manifest = verifiedManifest();
    const signature = signManifest(manifest, privateKey);
    const sig = { algorithm: "ed25519", publicKey: PUBLIC_KEY_JWK, signature };
    expect(verifyManifestSignature(manifest, sig)).toBe(true);
    expect(verifyManifestSignature({ ...manifest, version: "9.9.9" }, sig)).toBe(false);
    expect(verifyManifestSignature(manifest, { ...sig, publicKey: "" })).toBe(false);
    expect(verifyManifestSignature(manifest, { ...sig, algorithm: "rsa" })).toBe(false);
  });
});

describe("CP-7.5.3 runtime blocks", () => {
  const validDelegation = {
    acceptsTasks: true,
    taskTypes: ["routine-work"],
    artifactReturnTypes: ["summary"],
    defaultTargetRuntime: "local-service",
    requiresHumanApprovalBeforeExecution: true,
  };

  it("rejects a manifest whose agents[].trustTier is 'core'", () => {
    const result = validateAddOnManifest(
      baseManifest({ agents: [{ id: "a", displayName: "A", trustTier: "core", workspaceBehavior: "delegated" }] }),
      { runtimeShellVersion: "2.0.0-beta.1" },
    );
    expect(result.valid).toBe(false);
    expect(result.issues.find((i) => i.code === "runtime-agent-trust-tier-core")?.path).toBe(
      "agents[0].trustTier",
    );
  });

  it("rejects a manifest whose delegation requiresHumanApprovalBeforeExecution is false", () => {
    const result = validateAddOnManifest(
      baseManifest({ delegation: { ...validDelegation, requiresHumanApprovalBeforeExecution: false } }),
      { runtimeShellVersion: "2.0.0-beta.1" },
    );
    expect(result.valid).toBe(false);
    expect(result.issues.find((i) => i.code === "runtime-delegation-flag-bypassed")).toBeDefined();
  });

  it("accepts a valid agents[] + delegation pair", () => {
    const result = validateAddOnManifest(
      baseManifest({
        agents: [{ id: "a", displayName: "A", trustTier: "addon", workspaceBehavior: "delegated" }],
        delegation: validDelegation,
      }),
      { runtimeShellVersion: "2.0.0-beta.1" },
    );
    expect(result.valid).toBe(true);
  });
});

describe("CP-7.5.4 cross-manifest id-collision detection", () => {
  const coll = (overrides: Record<string, unknown>) => baseManifest(overrides);

  it("does not collide on same id with different publishers", () => {
    expect(
      detectRegistryIdCollisions(
        [coll({ id: "addon.browser", publisher: "local" })],
        [coll({ id: "addon.browser", publisher: "rogue" })],
      ),
    ).toEqual([]);
  });

  it("surfaces a collision on shared id@publisher, first-wins bundled", () => {
    const collisions = detectRegistryIdCollisions(
      [coll({ id: "addon.browser", publisher: "local", name: "Bundled" })],
      [coll({ id: "addon.browser", publisher: "local", name: "Sideloaded" })],
    );
    expect(collisions).toHaveLength(1);
    expect(collisions[0].collisions[0].source).toBe("bundled-catalog");
    expect(collisions[0].collisions[1].source).toBe("sideloaded-local");
  });

  it("surfaces idCollisions on the snapshot", () => {
    const bundled = coll({ id: "addon.browser", publisher: "local" });
    const snapshot = createAddOnRegistrySnapshot({
      bundled: [bundled],
      sideloaded: [coll({ id: "addon.browser", publisher: "local" })],
      installations: {},
    });
    expect(snapshot.idCollisions).toHaveLength(1);
    expect(snapshot.entries).toHaveLength(2);
  });
});

describe("rail menus (architecture + surface-routing)", () => {
  it("createRosHarnessMenu exposes the G0 harness tool catalog", () => {
    const menu = createRosHarnessMenu([], {});
    expect(menu.menuId).toBe(ROS_HARNESS_MENU_ID);
    expect(menu.nativeTools).toHaveLength(G0_HARNESS_TOOL_CATALOG.length);
    expect(menu.nativeTools?.[0]?.name).toBe(G0_HARNESS_TOOL_CATALOG[0].name);
  });

  it("createShellRailMenus always leads with the ROS Harness menu", () => {
    const menus = createShellRailMenus([], {});
    expect(menus[0].menuId).toBe(ROS_HARNESS_MENU_ID);
  });
});
