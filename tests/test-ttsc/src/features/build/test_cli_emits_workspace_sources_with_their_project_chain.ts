import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { WatchInputPublication } from "../../../../../packages/ttsc/src/compiler/internal/build/WatchInputPublication";
import { WorkspaceTransformPlan } from "../../../../../packages/ttsc/src/compiler/internal/build/WorkspaceTransformPlan";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestProject } from "../../../../utils/src/TestProject";
import { passClock } from "../../../../utils/src/internal/passClock";

/**
 * Verifies that the CLI prepares one native host for the current workspace
 * owners even when its entry has no transforms.
 *
 * 1. Plan the emitted files of an entry with and without its own registration,
 *    while a regular file stands where an owner's dependency would be installed
 *    (samchon/ttsc#3600).
 * 2. Change an owner's config, add a nearer one and change workspace membership.
 * 3. Check exact registration order, host counts, skipped work and watch inputs.
 * 4. Remove and restore the workspace. Reject a second owner and retry.
 *
 * @evidence contracts/testing.md#behavioral-verification The planner reads real workspace manifests and configs. Injected load and build callbacks inspect the actual serialized native plan without launching a compiler.
 * @evidence contracts/testing.md#independent-expectations Package layout and authored plugin labels determine the expected chain and registration positions. A failed registration must preserve both config hashes for watch recovery.
 * @evidence contracts/testing.md#distinguishing-cases Empty and linked entries, repeated options, unchanged and moved owners, a removed source and disabled plugins exercise distinct dispatch decisions. Forwarding a flag must skip listing for empty patterns and missing or empty wildcard directories, then discover a restored member. Removing the workspace must drop package observations.
 * @evidence contracts/testing.md#execution-ownership The unit runner owns temporary project files and awaits the planner and watch handoffs. No Go build or CLI child is started.
 */
export async function test_cli_emits_workspace_sources_with_their_project_chain(): Promise<void> {
  const config = (...labels: string[]) =>
    JSON.stringify({
      compilerOptions: {
        plugins: labels.map((label) => ({ transform: "file-chain", label })),
      },
    });
  const root = fs.realpathSync.native(
    TestProject.createProject({
      "package.json": "{}",
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "tsconfig.json": "{}",
      "packages/engine/package.json": "{}",
      "packages/engine/tsconfig.json": config("first", "second"),
      "packages/engine/src/index.ts": "export {};",
      "packages/engine/node_modules/dep": "not a package",
      "src/index.ts": "export {};",
    }),
  );
  const source = path.join(root, "plugin");
  const execution = BuildExecution.resolveExecutionContext({
    cwd: root,
    plugins: false,
    binary: process.execPath,
  });
  const entry = path.join(root, "src", "index.ts");
  const engine = path.join(root, "packages", "engine", "src", "index.ts");
  const tsconfig = path.join(root, "packages", "engine", "tsconfig.json");
  const dependency = path.join(
    root,
    "packages",
    "engine",
    "node_modules",
    "dep",
    "package.json",
  );
  const manifest = path.join(root, "pnpm-workspace.yaml");
  const binary = process.execPath;
  const linked: ITtscLoadedNativePlugin = {
    binary,
    kind: "linked",
    source,
    stage: "transform",
    capabilities: { fileTransformProjects: true },
    config: { transform: "file-chain", label: "app" },
  };
  const calls = { loads: 0, links: 0, emits: 0, listings: 0 };
  let observed: Readonly<Record<string, string>> = {};
  let plan:
    | {
        entries: number[];
        registrations: number[];
        projects: { tsconfig: string; sources: string[] }[];
      }
    | undefined;
  let labels: unknown[] = [];
  let publications: (readonly string[])[] = [];
  const run = (
    plugins: ITtscLoadedNativePlugin[],
    files?: string[],
    mode?:
      | "disabled"
      | "reject"
      | "rejectSecond"
      | {
          passthrough?: readonly string[];
          compilerOptions?: { rootDir?: string; preserveSymlinks?: boolean };
        },
  ) => {
    const selection = typeof mode === "object" ? mode : undefined;
    plan = undefined;
    labels = [];
    publications = [];
    return WatchInputPublication.runAsync(
      WorkspaceTransformPlan.emit(
        {
          ...(mode === "disabled" ? { plugins: false as const } : {}),
          passthrough: selection?.passthrough,
          onWorkspaceInputs: (inputs) => {
            observed = inputs;
          },
          onWorkspaceSources: async (directories) => {
            await Promise.resolve();
            if (
              mode === "reject" ||
              (mode === "rejectSecond" && publications.length)
            )
              throw new Error("source registration rejected");
            publications.push(directories);
          },
        },
        selection?.compilerOptions
          ? {
              ...execution,
              project: {
                ...execution.project,
                compilerOptions: {
                  ...execution.project.compilerOptions,
                  ...selection.compilerOptions,
                },
              },
            }
          : execution,
        plugins,
        {
          files,
          sources() {
            ++calls.listings;
            return [entry, engine];
          },
          *load(tsconfig, publish) {
            yield publish?.([source]);
            assert.ok(publications.at(-1)?.includes(source));
            ++calls.loads;
            const project = readProjectConfig({ tsconfig });
            return {
              project,
              hostInputs: [tsconfig, dependency],
              hostInputHashes: {
                [tsconfig]: createHash("sha256")
                  .update(fs.readFileSync(tsconfig))
                  .digest("hex"),
                // A host reports a path it found absent without a digest.
                [dependency]: null,
              },
              hostInputRealpaths: { [tsconfig]: tsconfig },
              descriptorReadsDeclared: true,
              discoveryInputsComplete: true,
              workspace: {
                environment: () => undefined,
                plugins: project.compilerOptions.plugins.map((config) => ({
                  ...linked,
                  config,
                })),
                link(sources) {
                  ++calls.links;
                  assert.deepEqual(sources, [source]);
                  return binary;
                },
              },
            };
          },
          build(options, _selected, plugins) {
            ++calls.emits;
            labels = plugins.map((plugin) => plugin.config.label);
            const file = options.env?.TTSC_LINKED_TRANSFORM_PROJECTS;
            if (file) plan = JSON.parse(fs.readFileSync(file, "utf8"));
            return { status: 0, diagnostics: [], stdout: "", stderr: "" };
          },
        },
      ),
    );
  };
  await run([], undefined, "disabled");
  await assert.rejects(
    run([], [entry, engine], "reject"),
    /source registration rejected/,
  );
  assert.deepEqual(calls, { loads: 0, links: 0, emits: 0, listings: 0 });
  await run([]);
  assert.deepEqual(labels, ["first", "second"]);
  assert.deepEqual(plan?.entries, [1, 1]);
  assert.deepEqual(plan?.registrations, [0, 0]);
  assert.deepEqual(plan?.projects[1], {
    tsconfig,
    cwd: path.dirname(tsconfig),
    sources: [engine],
  });
  assert.ok(observed[tsconfig]?.startsWith("sha256:"));
  assert.equal(observed[dependency], "missing");
  await run([], [entry, engine]);
  assert.deepEqual(
    calls,
    { loads: 1, links: 1, emits: 2, listings: 1 },
    "the plan of an unchanged workspace was made again",
  );
  await run([linked], [entry, engine]);
  assert.deepEqual(labels, ["app", "first", "second"]);
  assert.deepEqual(plan?.registrations, [0, 0, 0]);
  fs.writeFileSync(tsconfig, config("updated"));
  await run([linked], [entry, engine]);
  assert.deepEqual(labels, ["app", "updated"]);
  assert.deepEqual(plan?.entries, [0, 1]);
  assert.deepEqual(plan?.registrations, [0, 0]);
  assert.deepEqual(calls, { loads: 3, links: 1, emits: 4, listings: 1 });

  const nested = path.join(path.dirname(engine), "tsconfig.json");
  fs.writeFileSync(nested, config("nested"));
  await run([linked], [entry, engine]);
  assert.deepEqual(labels, ["app", "nested"]);
  assert.equal(plan?.projects[1]?.tsconfig, nested);
  await run([linked], [entry]);
  assert.deepEqual(labels, ["app"]);
  assert.equal(plan, undefined);
  fs.writeFileSync(manifest, "packages: []\n");
  assert.equal(await run([], [entry, engine]), undefined);
  const selections = [
    {},
    { passthrough: ["--strict"] },
    { passthrough: ["--target", "es2022"] },
    { passthrough: ["--rootDir", "..", "--strict", "false"] },
    { compilerOptions: { preserveSymlinks: true } },
    { compilerOptions: { rootDir: ".." } },
  ];
  const checkEmpty = async () => {
    for (const selection of selections)
      assert.equal(await run([], undefined, selection), undefined);
  };
  fs.writeFileSync(manifest, "packages:\n  - unrelated/*\n");
  await checkEmpty();
  const wildcard = path.join(root, "unrelated");
  const missing = observed[wildcard];
  fs.mkdirSync(wildcard);
  await checkEmpty();
  const empty = observed[wildcard];
  assert.deepEqual(
    {
      listings: calls.listings,
      missing,
      entries: empty?.startsWith("entries:"),
    },
    { listings: 1, missing: "missing", entries: true },
  );
  assert.deepEqual(calls, { loads: 4, links: 1, emits: 6, listings: 1 });
  fs.writeFileSync(manifest, "packages: []\n");
  await checkEmpty();
  const emptyListings = calls.listings;
  fs.unlinkSync(manifest);
  await run([], [entry]);
  assert.deepEqual(
    {
      emptyListings,
      manifest: observed[manifest],
      package: observed[path.join(root, "package.json")],
    },
    { emptyListings: 1, manifest: "missing", package: undefined },
  );

  fs.writeFileSync(manifest, "packages:\n  - packages/*\n");
  for (const selection of selections) {
    await run([], undefined, selection);
    assert.deepEqual(labels, ["nested"]);
  }
  assert.equal(calls.listings, 1 + selections.length);
  const sibling = path.join(path.dirname(tsconfig), "sibling.ts");
  fs.writeFileSync(sibling, "export {};");
  const files = [entry, sibling, engine];
  // A failed load cannot tell whether it read a file saved just before it.
  passClock(fs.statSync(nested).ctimeMs + 100);
  await assert.rejects(run([], files, "rejectSecond"), /registration rejected/);
  const afterFailure = [observed[tsconfig], observed[nested]];
  fs.writeFileSync(tsconfig, config("repaired"));
  await run([], files);
  assert.deepEqual(labels, ["repaired", "nested"]);
  assert.deepEqual(
    { afterFailure, publications },
    {
      publications: [[source], [source]],
      afterFailure: ["updated", "nested"].map(
        (label) =>
          "sha256:" + createHash("sha256").update(config(label)).digest("hex"),
      ),
    },
  );
}
