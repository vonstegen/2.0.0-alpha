// Intent citation: docs/architecture/ADR-055-resonant-extension-framework.md
//
// Import-boundary guard (U2). Production code and the canonical SDK must not
// import from the `-testing` package. After the dependency-direction reversal,
// `packages/addon-sdk-testing` consumes the canonical SDK — never the reverse.
//
// Production files are discovered recursively under `packages/addon-sdk/src`
// and the root `src/` (no hardcoded list), so newly added production modules
// are covered automatically. Only module specifiers — import/export-from,
// side-effect import, dynamic import(), and require() — are checked, so prose
// mentions in comments are not flagged.

import { readFileSync, readdirSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Matched as a path/package segment. Covers the bare path form
// ("packages/addon-sdk-testing"), its "/src" subpath, relative paths that
// resolve into the package ("../../packages/addon-sdk-testing/..."), and the
// scoped name ("@resonantos/addon-sdk-testing").
const FORBIDDEN_PACKAGE_SEGMENT = /addon-sdk-testing/;

// Module-specifier extraction: import ... from, export ... from, side-effect
// import "…", dynamic import("…"), and require("…").
const MODULE_SPECIFIER_PATTERNS: RegExp[] = [
  /\bfrom\s*["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']/g,
  /\brequire\s*\(\s*["']([^"']+)["']/g,
  /\bimport\s+["']([^"']+)["']/g,
];

const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

const EXCLUDED_DIR_NAMES = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".turbo",
  ".next",
  ".output",
  "fixtures",
  "fixture",
  "__fixtures__",
  "test-fixtures",
  "__mocks__",
  "mocks",
  "__snapshots__",
  "generated",
  ".generated",
  "vendor",
]);

const isTestOrSpecFile = (name: string): boolean => /\.(test|spec)\.[^.]+$/i.test(name);
const isDeclarationFile = (name: string): boolean => /\.d\.(ts|mts|cts)$/i.test(name);

const isProductionSourceFile = (filePath: string): boolean => {
  const name = basename(filePath);
  if (isTestOrSpecFile(name)) return false;
  if (isDeclarationFile(name)) return false;
  return SOURCE_EXTENSIONS.has(extname(name));
};

const discoverProductionSources = (root: string): string[] => {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (EXCLUDED_DIR_NAMES.has(entry.name)) continue;
        walk(full);
      } else if (entry.isFile() && isProductionSourceFile(full)) {
        found.push(full);
      }
    }
  };
  walk(root);
  return found;
};

const extractModuleSpecifiers = (source: string): Set<string> => {
  const specifiers = new Set<string>();
  for (const pattern of MODULE_SPECIFIER_PATTERNS) {
    for (const match of source.matchAll(pattern)) {
      specifiers.add(match[1]);
    }
  }
  return specifiers;
};

const CANONICAL_PRODUCTION_MODULES = [
  "architecture.ts",
  "contracts.ts",
  "index.ts",
  "isolation.ts",
  "native-tools.ts",
  "permission-diff.ts",
  "registry.ts",
  "surface-routing.ts",
  "validation.ts",
];

describe("import boundary: production must not import from addon-sdk-testing", () => {
  const productionFiles = [
    ...new Set([
      ...discoverProductionSources(resolve("packages/addon-sdk/src")),
      ...discoverProductionSources(resolve("src")),
    ]),
  ].sort();

  it("discovers the expected production modules recursively (no hardcoded scan list)", () => {
    expect(productionFiles).toContain(resolve("src/modules/addons/controller.ts"));
    for (const module of CANONICAL_PRODUCTION_MODULES) {
      expect(productionFiles).toContain(resolve("packages/addon-sdk/src", module));
    }
  });

  it("no production source imports from the addon-sdk-testing package", () => {
    const violations: { file: string; specifier: string }[] = [];
    for (const file of productionFiles) {
      const source = readFileSync(file, "utf8");
      for (const specifier of extractModuleSpecifiers(source)) {
        if (FORBIDDEN_PACKAGE_SEGMENT.test(specifier)) {
          violations.push({ file: relative(process.cwd(), file), specifier });
        }
      }
    }
    expect(
      violations,
      violations.map((violation) => `${violation.file}: imports "${violation.specifier}"`).join("\n"),
    ).toEqual([]);
  });
});
