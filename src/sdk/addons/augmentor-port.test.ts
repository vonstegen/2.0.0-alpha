// Intent citation: docs/architecture/ADR-018-addon-sdk-v0.md

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { validateAddOnManifest } from "./validation";

// Draft manifests porting Manolo Remiddi's augmentor-dsh-extension-plugin
// (https://github.com/ManoloRemiddi/augmentor-dsh-extension-plugin) onto the
// Add-on SDK V0 contracts: the Chrome side panel becomes a ui-module add-on,
// the dsh-augmentor cordis plugin becomes an agent-addon. Validated as
// sideload — a third-party port is sideloaded-unverified by definition.
describe("Augmentor reference port manifests", () => {
  for (const file of ["augmentor-browser.json", "augmentor-agent.json"]) {
    it(`${file} conforms to Add-on SDK V0 sideload validation with zero issues`, () => {
      const manifest = JSON.parse(
        readFileSync(resolve(process.cwd(), "examples", "addons", file), "utf8"),
      ) as unknown;

      const validation = validateAddOnManifest(manifest, { source: "sideload" });

      expect(validation.issues).toEqual([]);
    });
  }
});
