import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import * as api from "../../../../packages/unplugin/src/api";
import bun from "../../../../packages/unplugin/src/bun";
import register from "../../../../packages/unplugin/src/bun-register";
import esbuild from "../../../../packages/unplugin/src/esbuild";
import farm from "../../../../packages/unplugin/src/farm";
import root from "../../../../packages/unplugin/src/index";
import next from "../../../../packages/unplugin/src/next";
import rolldown from "../../../../packages/unplugin/src/rolldown";
import rollup from "../../../../packages/unplugin/src/rollup";
import rspack from "../../../../packages/unplugin/src/rspack";
import turbopack from "../../../../packages/unplugin/src/turbopack";
import vite from "../../../../packages/unplugin/src/vite";
import webpack from "../../../../packages/unplugin/src/webpack";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies the package publishes every entry with the declaration of the module
 * kind each condition loads.
 *
 * An entry added without its export, or an ESM condition typed by the CommonJS
 * declaration, type-checks in the workspace and fails for a consumer.
 *
 * 1. Require one entry file per documented entry point, and nothing else.
 * 2. Build the exact export map those entries need, and compare the manifest's.
 * 3. Compare the older resolvers' fields and the files a bundler must not drop.
 * 4. Require each entry's own module to export what a consumer calls.
 *
 * @evidence contracts/testing.md#behavioral-verification Reads the published manifest and imports every entry module. The complete export map, type fallbacks, side effect list and callable exports are compared.
 * @evidence contracts/testing.md#independent-expectations Node and TypeScript define which declaration extension describes an `.mjs` and a CommonJS `.js` file. The entry names are the documented adapters, written as literals.
 * @evidence contracts/testing.md#distinguishing-cases Thirteen entries each hold both conditions, their declarations and the fallback. The API entry has named exports only, the root a factory object, and the others a function.
 * @evidence contracts/testing.md#execution-ownership This unit reads one manifest and one directory. No package is built, packed or installed.
 */
export function test_package_exports_name_each_entry_in_both_module_kinds(): void {
  const directory = path.join(
    TestProject.WORKSPACE_ROOT,
    "packages",
    "unplugin",
  );
  const manifest = JSON.parse(
    fs.readFileSync(path.join(directory, "package.json"), "utf8"),
  ) as Record<string, unknown>;
  const functions = {
    bun,
    "bun-register": register,
    esbuild,
    farm,
    next,
    rolldown,
    rollup,
    rspack,
    turbopack,
    vite,
    webpack,
  };
  const entries = ["index", "api", ...Object.keys(functions)];
  assert.deepEqual(
    fs
      .readdirSync(path.join(directory, "src"), { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort(),
    entries.map((name) => `${name}.ts`).sort(),
  );

  assert.deepEqual(manifest.exports, {
    ...Object.fromEntries(
      entries.map((name) => [
        name === "index" ? "." : `./${name}`,
        {
          import: {
            types: `./lib/${name}.d.mts`,
            default: `./lib/${name}.mjs`,
          },
          require: {
            types: `./lib/${name}.d.cts`,
            default: `./lib/${name}.js`,
          },
          types: `./lib/${name}.d.ts`,
          default: `./lib/${name}.js`,
        },
      ]),
    ),
    "./package.json": "./package.json",
  });
  // A resolver takes the first condition that matches, so the order decides.
  for (const [name, conditions] of Object.entries(
    manifest.exports as Record<string, string | Record<string, unknown>>,
  )) {
    if (typeof conditions === "string") continue;
    assert.deepEqual(
      Object.keys(conditions),
      ["import", "require", "types", "default"],
      name,
    );
    for (const kind of ["import", "require"])
      assert.deepEqual(
        Object.keys(conditions[kind] as object),
        ["types", "default"],
        `${name} ${kind}`,
      );
  }

  assert.equal(manifest.type, undefined, "a .js file is CommonJS");
  assert.equal(manifest.main, "lib/index.js");
  assert.equal(manifest.module, "lib/index.mjs");
  assert.equal(manifest.types, "lib/index.d.ts");
  assert.deepEqual(manifest.typesVersions, {
    "*": {
      "lib/*": ["lib/*"],
      "package.json": ["package.json"],
      "*": ["lib/*"],
    },
  });
  assert.deepEqual(manifest.files, ["README.md", "lib", "src"]);
  assert.deepEqual(
    manifest.sideEffects,
    ["./lib/bun-register.js", "./lib/bun-register.mjs"],
    "only the preload acts by being imported",
  );

  for (const [name, entry] of Object.entries(functions))
    assert.equal(typeof entry, "function", name);
  assert.equal(typeof root.vite, "function");
  assert.equal(typeof api.resolveOptions, "function");
}
