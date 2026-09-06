// Intent citation: docs/architecture/ADR-018-addon-sdk-v0.md
// Intent citation: docs/addons/resonant-extension-framework/IMPLEMENTATION_ROADMAP_V0.1.md (M0 Test A — Hello Resonant)

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { AddOnInstallation, AddOnManifest } from "../../core/contracts";
import { createDefaultInstallation } from "../../core/defaults";
import { createAddOnRegistryEntry } from "./registry";
import { createAddOnSurfaceDockRoutes } from "./surface-routing";
import { validateAddOnManifest } from "./validation";

const loadHelloResonant = (): AddOnManifest =>
  JSON.parse(readFileSync(resolve(process.cwd(), "examples", "addons", "hello-resonant.json"), "utf8")) as AddOnManifest;

describe("Hello Resonant testing add-on", () => {
  it("validates as a sideloaded declarative add-on", () => {
    const validation = validateAddOnManifest(loadHelloResonant(), { source: "sideload" });

    expect(validation.valid).toBe(true);
    expect(validation.manifestId).toBe("addon.hello-resonant");
    expect(validation.issues.filter((issue) => issue.severity === "error")).toEqual([]);
  });

  it("derives a correct registry entry from the manifest", () => {
    const entry = createAddOnRegistryEntry(loadHelloResonant(), { registrySource: "sideloaded-local" });

    expect(entry.addonId).toBe("addon.hello-resonant");
    expect(entry.name).toBe("Hello Resonant");
    expect(entry.category).toBe("tool");
    expect(entry.runtimeType).toBe("ui-module");
    expect(entry.provenanceTier).toBe("sideloaded-unverified");
    expect(entry.verificationState).toBe("unverified");
    expect(entry.reviewState).toBe("unreviewed");
    expect(entry.requestedCapabilities).toEqual([]);
  });

  it("routes the declared surface into the shell dock when installed and enabled", () => {
    const manifest = loadHelloResonant();
    const installation: AddOnInstallation = {
      ...createDefaultInstallation(manifest, "sideload"),
      installed: true,
      enabled: true,
      status: "enabled",
    };

    const routes = createAddOnSurfaceDockRoutes([manifest], { [manifest.id]: installation });

    expect(routes).toEqual([
      {
        addonId: "addon.hello-resonant",
        surfaceId: "hello-resonant-panel",
        sectionId: "hello-resonant",
        label: "Hello Resonant",
        eyebrow: "SDK",
        dockIcon: "hello-resonant",
        order: 500,
      },
    ]);
  });
});
