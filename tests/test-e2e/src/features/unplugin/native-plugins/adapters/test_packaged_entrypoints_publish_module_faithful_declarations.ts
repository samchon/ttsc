import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { packWorkspacePackage } from "../../../../internal/packWorkspacePackage";

/**
 * Verifies the packed package publishes module-faithful declarations that real
 * consumers compile against.
 *
 * A declaration that claims the wrong module kind for its runtime branch
 * type-checks in the workspace and fails for a consumer: an ESM condition typed
 * as CommonJS, or a missing file behind a condition. Resolving declarations
 * from the packed artifact shows what a registry install receives, including a
 * Node10 consumer's `typesVersions` deep import.
 *
 * 1. Extract the packed adapter and open the prepared or freshly packed peer.
 * 2. Link the adapter dependency and verify the consumer's peer resolution.
 * 3. Load every documented entry as ESM and as CommonJS, using the published peer
 *    export map for ttsc.
 * 4. Compile NodeNext and Bundler consumers with TypeScript-Go, and NodeNext and
 *    Node10 consumers with the legacy compiler, and assert every one succeeds.
 *
 * @evidence contracts/testing.md#behavioral-verification Node loads all thirteen packed entries in both module kinds using the published peer export map, so an entry that is not exported, or whose runtime file was not built, fails here. Extracted package consumers compile with TypeScript-Go NodeNext/Bundler and legacy NodeNext/Node10.
 * @evidence contracts/testing.md#independent-expectations Independent compiler acceptance against installed declarations is behavioral oracle; skipLibCheck limits library-body checking.
 * @evidence contracts/testing.md#distinguishing-cases ESM/CJS consumers, two compiler families, modern resolver conditions and Node10 deep import.
 * @evidence contracts/testing.md#execution-ownership The packaging.unplugin-declarations boundary passes its selected project and native compiler.
 * @evidence contracts/e2e.md#necessary-boundary Actual packed/extracted artifact and consumer compiler processes detect export/type publication mismatch hidden by workspace imports.
 * @evidence contracts/e2e.md#shared-execution Both runtime modes and all four type checks borrow one adapter archive. The packed SDK caller also reuses its existing installed ttsc peer.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Private fixture project paths separate mutable inputs and project cache identity from other entries. Child completion is awaited or collected synchronously; sessions and consumers have private tracked roots. Abrupt cancellation is not explicitly verified.
 * @evidence contracts/e2e.md#preserved-coverage Retained assertions: extracted package consumers compile with TypeScript-Go NodeNext/Bundler and legacy NodeNext/Node10, covering ESM/CJS adapter imports and deep options type. No portable assertion is transferred or waived; manifest-shape and file-existence helper is removed as arrangement-only, while all real consumer compiler assertions remain.
 */
export async function test_packaged_entrypoints_publish_module_faithful_declarations(prepared?: {
  project: string;
  sdk: string;
  nativeCompiler: string;
}): Promise<void> {
  const consumer = TestProject.tmpdir(
    "ttsc-unplugin-types-",
    prepared?.project,
  );
  const packages = path.join(TestProject.WORKSPACE_ROOT, "packages");
  const adapter = path.join(packages, "unplugin");
  const sdk = path.join(packages, "ttsc");
  const candidateAdapter = path.join(
    consumer,
    "node_modules",
    "@ttsc",
    "unplugin",
  );
  const candidateSdk =
    prepared?.sdk ?? path.join(consumer, "node_modules", "ttsc");
  packWorkspacePackage(adapter, candidateAdapter);
  linkPackageDependency(
    consumer,
    "unplugin",
    path.join(adapter, "node_modules", "unplugin"),
  );
  if (!prepared) {
    packWorkspacePackage(sdk, candidateSdk);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(candidateSdk, "package.json"), "utf8"),
    ) as { dependencies: Record<string, string> };
    for (const name of [...Object.keys(manifest.dependencies), "typescript"])
      linkPackageDependency(
        consumer,
        name,
        path.join(sdk, "node_modules", name),
      );
  }
  const requireAdapter = createRequire(
    path.join(candidateAdapter, "package.json"),
  );
  assert.equal(
    fs.realpathSync.native(requireAdapter.resolve("ttsc/package.json")),
    fs.realpathSync.native(path.join(candidateSdk, "package.json")),
    "packed adapter must use the consumer's ttsc peer",
  );
  TestProject.writeFiles(consumer, {
    "package.json": JSON.stringify({ private: true, type: "module" }),
    "tsconfig.nodenext.json": JSON.stringify({
      compilerOptions: {
        module: "nodenext",
        moduleResolution: "nodenext",
        noEmit: true,
        skipLibCheck: true,
        strict: true,
        verbatimModuleSyntax: true,
      },
      files: ["consumer.mts", "consumer.cts"],
    }),
    "tsconfig.bundler.json": JSON.stringify({
      compilerOptions: {
        module: "esnext",
        moduleResolution: "bundler",
        noEmit: true,
        skipLibCheck: true,
        strict: true,
        verbatimModuleSyntax: true,
      },
      files: ["consumer.ts"],
    }),
    "tsconfig.node10.json": JSON.stringify({
      compilerOptions: {
        ignoreDeprecations: "6.0",
        module: "esnext",
        moduleResolution: "node10",
        noEmit: true,
        skipLibCheck: true,
        strict: true,
      },
      files: ["consumer.node10.ts"],
    }),
    "consumer.mts": esmConsumerSource(),
    "consumer.cts": commonJsConsumerSource(),
    "consumer.ts": esmConsumerSource(),
    "consumer.node10.ts": `${esmConsumerSource()}
import type { TtscUnpluginOptions } from "@ttsc/unplugin/lib/core/options";
const options: TtscUnpluginOptions = {};
void options;
`,
  });

  for (const [moduleKind, program] of [
    [
      "module",
      `for (const entry of ${JSON.stringify(ENTRIES)}) await import(entry);`,
    ],
    [
      "commonjs",
      `for (const entry of ${JSON.stringify(ENTRIES)}) require(entry);`,
    ],
  ] as const) {
    const result = TestProject.spawn(
      process.execPath,
      [`--input-type=${moduleKind}`, "--eval", program],
      { cwd: consumer },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }

  for (const config of ["tsconfig.nodenext.json", "tsconfig.bundler.json"]) {
    const result = TestProject.spawn(
      prepared?.nativeCompiler ?? TestProject.TSGO_BINARY,
      ["--project", config, "--pretty", "false"],
      { cwd: consumer },
    );
    assert.equal(
      result.status,
      0,
      `${config} failed against the packed declarations:\n${result.stdout}${result.stderr}`,
    );
  }
  const legacyCompiler = resolveLegacyTypeScriptCompiler();
  for (const config of ["tsconfig.nodenext.json", "tsconfig.node10.json"]) {
    const result = TestProject.spawn(
      process.execPath,
      [legacyCompiler, "--project", config, "--pretty", "false"],
      { cwd: consumer },
    );
    assert.equal(
      result.status,
      0,
      `ts-legacy ${config} failed against the packed declarations:\n${result.stdout}${result.stderr}`,
    );
  }
}

/** Every documented entry, which the consumers below import by name as well. */
const ENTRIES = [
  "@ttsc/unplugin",
  "@ttsc/unplugin/api",
  "@ttsc/unplugin/bun",
  "@ttsc/unplugin/bun-register",
  "@ttsc/unplugin/esbuild",
  "@ttsc/unplugin/farm",
  "@ttsc/unplugin/next",
  "@ttsc/unplugin/rolldown",
  "@ttsc/unplugin/rollup",
  "@ttsc/unplugin/rspack",
  "@ttsc/unplugin/turbopack",
  "@ttsc/unplugin/vite",
  "@ttsc/unplugin/webpack",
];

function linkPackageDependency(
  consumer: string,
  name: string,
  target: string,
): void {
  const link = path.join(consumer, "node_modules", ...name.split("/"));
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(
    fs.realpathSync(target),
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
}

function resolveLegacyTypeScriptCompiler(): string {
  const unplugin = path.join(
    TestProject.WORKSPACE_ROOT,
    "packages",
    "unplugin",
  );
  const manifest = TestProject.REQUIRE_FROM_TEST.resolve(
    "ts-legacy/package.json",
    { paths: [unplugin] },
  );
  return path.join(path.dirname(manifest), "bin", "tsc");
}

function esmConsumerSource(): string {
  return `
import root from "@ttsc/unplugin";
import { resolveOptions } from "@ttsc/unplugin/api";
import bun from "@ttsc/unplugin/bun";
import register from "@ttsc/unplugin/bun-register";
import esbuild from "@ttsc/unplugin/esbuild";
import farm from "@ttsc/unplugin/farm";
import next from "@ttsc/unplugin/next";
import rolldown from "@ttsc/unplugin/rolldown";
import rollup from "@ttsc/unplugin/rollup";
import rspack from "@ttsc/unplugin/rspack";
import turbopack from "@ttsc/unplugin/turbopack";
import vite from "@ttsc/unplugin/vite";
import webpack from "@ttsc/unplugin/webpack";

type Factory = (...args: any[]) => unknown;
const factories = [
  root.vite,
  bun,
  register,
  esbuild,
  farm,
  next,
  rolldown,
  rollup,
  rspack,
  turbopack,
  vite,
  webpack,
] satisfies readonly Factory[];
vite();
resolveOptions();
void factories;
`;
}

function commonJsConsumerSource(): string {
  return `
import root = require("@ttsc/unplugin");
import api = require("@ttsc/unplugin/api");
import bun = require("@ttsc/unplugin/bun");
import register = require("@ttsc/unplugin/bun-register");
import esbuild = require("@ttsc/unplugin/esbuild");
import farm = require("@ttsc/unplugin/farm");
import next = require("@ttsc/unplugin/next");
import rolldown = require("@ttsc/unplugin/rolldown");
import rollup = require("@ttsc/unplugin/rollup");
import rspack = require("@ttsc/unplugin/rspack");
import turbopack = require("@ttsc/unplugin/turbopack");
import vite = require("@ttsc/unplugin/vite");
import webpack = require("@ttsc/unplugin/webpack");

type Factory = (...args: any[]) => unknown;
const factories = [
  root.default.vite,
  bun.default,
  register.default,
  esbuild.default,
  farm.default,
  next.default,
  rolldown.default,
  rollup.default,
  rspack.default,
  turbopack.default,
  vite.default,
  webpack.default,
] satisfies readonly Factory[];
vite.default();
api.resolveOptions();
void factories;
`;
}
