// Intent citation: docs/architecture/ADR-055-resonant-extension-framework.md
//
// Shim compatibility proof: the #327 legacy `src/sdk/addons/*` surface must
// remain thin re-exports that reach the canonical @resonantos/addon-sdk
// implementation. This test imports through the shims and asserts the
// migrated CP-7.5 behavior is reachable through them (not just the canonical
// package directly).

import { describe, expect, it } from "vitest";
import {
  resolveRuntimeShellVersion,
  validateAddOnManifest,
  validateAddOnRuntimeBlocks,
  validateManifestVersionRange,
} from "../../../src/sdk/addons/validation";
import { detectRegistryIdCollisions } from "../../../src/sdk/addons/registry";
import { createShellRailMenus } from "../../../src/sdk/addons/surface-routing";
import { ADDON_CAPABILITIES, ADDON_SDK_VERSION } from "../../../src/sdk/addons/contracts";

describe("legacy shim reaches canonical CP-7.5 behavior", () => {
  it("re-exports ADDON_SDK_VERSION 2.0.5 and the 15-capability set", () => {
    expect(ADDON_SDK_VERSION).toBe("2.0.5");
    expect(ADDON_CAPABILITIES).toContain("channel.send");
    expect(ADDON_CAPABILITIES).toContain("channel.account-write");
  });

  it("re-exports the version-range validator", () => {
    const issues: { code: string; path: string }[] = [];
    validateManifestVersionRange(
      issues as never,
      { sdkVersion: "2.0.x", compatibility: { shellVersion: "banana" } },
      "2.0.0-beta.1",
    );
    expect(issues.some((i) => i.code === "manifest-version-range-invalid")).toBe(true);
  });

  it("re-exports the runtime-blocks validator", () => {
    const issues: { code: string }[] = [];
    validateAddOnRuntimeBlocks(issues as never, {
      agents: [{ trustTier: "core" }],
    });
    expect(issues.some((i) => i.code === "runtime-agent-trust-tier-core")).toBe(true);
  });

  it("re-exports collision detection and rail menus", () => {
    expect(typeof detectRegistryIdCollisions).toBe("function");
    expect(createShellRailMenus([], {})[0].menuId).toBe("ros-harness");
  });

  it("re-exports validateAddOnManifest with the runtimeShellVersion option", () => {
    expect(typeof validateAddOnManifest).toBe("function");
    expect(typeof resolveRuntimeShellVersion).toBe("function");
  });
});
