import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { WatchInputPublication } from "../../../../../packages/ttsc/src/compiler/internal/build/WatchInputPublication";
import { WorkspaceTransformPlan } from "../../../../../packages/ttsc/src/compiler/internal/build/WorkspaceTransformPlan";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies one emit combines only packages whose transforms it can link, and
 * that a combined chain is kept only while everything that formed it is known.
 *
 * A package that brings a host of its own offers nothing to link. A chain kept
 * over an answer that moved would run a stale transform for the rest of a
 * watch.
 *
 * 1. Let every package bring its own host, then all but one: the first emit is the
 *    entry's own, and the second leaves the other package to the entry.
 * 2. Repeat an emit whose packages give one steady answer, one whose link read a
 *    folder, and two answers about one file. Only the first is kept.
 * 3. Emit a source below a linked folder: the package it lies in owns it, and the
 *    watch hears of the link.
 * 4. Remember a list whose packages have no transform, and let a source join: the
 *    files are listed again.
 *
 * @evidence contracts/testing.md#behavioral-verification The plan written for the emitter, the published registrations and the counted loads are the observed results.
 * @evidence contracts/testing.md#independent-expectations Each owner of a source is written out from the fixture's folders, not read from the plan's own helpers.
 * @evidence contracts/testing.md#distinguishing-cases Each refused case differs from an accepted one in a single answer of a package.
 * @evidence contracts/testing.md#execution-ownership The unit supplies every load, listing and emit, so it starts no process.
 */
export async function test_workspace_emit_combines_only_packages_whose_transforms_link(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "tsconfig.json": "{}",
      "src/index.ts": "export {};",
      ...Object.fromEntries(
        ["engine", "view"].flatMap((name) => [
          [`packages/${name}/package.json`, "{}"],
          [`packages/${name}/tsconfig.json`, "{}"],
          [`packages/${name}/src/index.ts`, "export {};"],
        ]),
      ),
    }),
  );
  const at = (...parts: string[]): string => path.join(root, ...parts);
  const entry = at("src", "index.ts");
  const engine = at("packages", "engine", "src", "index.ts");
  const view = at("packages", "view", "src", "index.ts");
  const selected = BuildExecution.resolveExecutionContext({
    binary: process.execPath,
    cwd: root,
    plugins: false,
  });
  const linked: ITtscLoadedNativePlugin = {
    binary: process.execPath,
    capabilities: { fileTransformProjects: true },
    config: { transform: "chain" },
    kind: "linked",
    source: at("plugin"),
    stage: "transform",
  };
  type Load = NonNullable<typeof selected.pluginLoad>;
  type Registration = ReturnType<NonNullable<Load["workspace"]>["environment"]>;

  /** One watch, whose packages answer as `packages` says. */
  const open = (props: {
    compilers?: ITtscLoadedNativePlugin[];
    program: string[];
    packages?: (name: string) => {
      ownHost?: boolean;
      realpaths?: Record<string, string>;
      /** What linking the package's source read of the workspace. */
      registration?: Registration;
      sources?: string[];
    };
    remembers?: boolean;
  }) => {
    const compilers = props.compilers ?? [linked];
    const execution = {
      ...selected,
      pluginLoad: { compilerTarget: "7.1" } as Load,
    };
    const calls = { listings: 0, loads: 0 };
    let inputs: Readonly<Record<string, string>> = {};
    const published: unknown[] = [];
    return {
      calls,
      inputs: () => inputs,
      published,
      /** Emit once. Returns the owner of each source, or `null` without a plan. */
      emit: async (): Promise<Record<string, string> | null> => {
        let owners: Record<string, string> | null = null;
        await WatchInputPublication.runAsync(
          WorkspaceTransformPlan.emit(
            {
              onWorkspaceInputs: (observed) => void (inputs = observed),
              onWorkspaceSources: async (...args) =>
                void published.push(args[2]),
              ...(props.remembers === true
                ? {
                    residentBuild: async () => undefined,
                    residentPlanFile: (name) => at(name),
                    sourcesMayJoin: () => true,
                  }
                : {}),
            },
            execution,
            compilers,
            {
              build: (options) => {
                const file = options.env?.TTSC_LINKED_TRANSFORM_PROJECTS;
                if (file !== undefined) {
                  const plan = JSON.parse(fs.readFileSync(file, "utf8")) as {
                    projects: { sources: string[]; tsconfig: string }[];
                    unowned: string[];
                  };
                  owners = Object.fromEntries([
                    ...plan.unowned.map((source) => [source, "entry"]),
                    ...plan.projects.flatMap(({ sources, tsconfig }) =>
                      sources.map((source) => [
                        source,
                        path.basename(path.dirname(tsconfig)),
                      ]),
                    ),
                  ]) as Record<string, string>;
                }
                return { diagnostics: [], status: 0, stderr: "", stdout: "" };
              },
              *load(tsconfig, publish) {
                ++calls.loads;
                yield publish?.([linked.source]);
                const answer =
                  props.packages?.(path.basename(path.dirname(tsconfig))) ?? {};
                return {
                  compilerTarget: "7.1",
                  descriptorReadsDeclared: true,
                  discoveryInputsComplete: true,
                  hostInputHashes: {
                    [tsconfig]: createHash("sha256")
                      .update(fs.readFileSync(tsconfig))
                      .digest("hex"),
                  },
                  hostInputRealpaths: answer.realpaths ?? {},
                  hostInputs: [tsconfig],
                  project: readProjectConfig({ tsconfig }),
                  ...(answer.ownHost === true
                    ? {}
                    : {
                        workspace: {
                          environment: () => answer.registration,
                          link: () => process.execPath,
                          plugins: (answer.sources ?? [linked.source]).map(
                            (source) => ({ ...linked, source }),
                          ),
                        },
                      }),
                };
              },
              sources: () => {
                ++calls.listings;
                return props.program;
              },
            },
          ),
        );
        return owners;
      },
    };
  };
  const ledger = new TestFailureLedger();

  // 1. A host of its own.
  await ledger.rowAsync("every package brings its own host", async () => {
    const watch = open({
      packages: () => ({ ownHost: true }),
      program: [entry, engine, view],
    });
    assert.equal(await watch.emit(), null);
    assert.equal(watch.calls.loads, 2);
  });
  await ledger.rowAsync("one package brings its own host", async () => {
    const watch = open({
      packages: (name) => ({ ownHost: name !== "view" }),
      program: [entry, engine, view],
    });
    assert.deepEqual(await watch.emit(), {
      [entry]: "entry",
      [engine]: "entry",
      [view]: "view",
    });
  });

  // 2. What a kept chain rests on.
  const shared = at("packages", "schema.json");
  fs.writeFileSync(shared, "{}");
  const other = at("package.json");
  const registration: Registration = {
    [at("packages")]: { entries: [["schema.json", "file"]] },
  };
  for (const [label, packages, kept] of [
    [
      "one steady answer",
      () => ({ realpaths: { [shared]: shared }, sources: [at("own")] }),
      true,
    ],
    [
      "a link that read a folder",
      () => ({ registration, sources: [at("own")] }),
      false,
    ],
    [
      "two answers about one file",
      (name: string) => ({
        realpaths: { [shared]: name === "view" ? other : shared },
      }),
      false,
    ],
  ] as const)
    await ledger.rowAsync(label, async () => {
      const watch = open({ packages, program: [entry, engine, view] });
      const owners = {
        [entry]: "entry",
        [engine]: "engine",
        [view]: "view",
      };
      assert.deepEqual(await watch.emit(), owners);
      assert.deepEqual(await watch.emit(), owners);
      assert.equal(watch.calls.loads, kept ? 2 : 4);
      assert.deepEqual(
        watch.published.filter((observed) => observed !== undefined),
        label === "a link that read a folder"
          ? [registration, registration]
          : [],
      );
    });

  // 3. A linked folder.
  await ledger.rowAsync("a source below a linked folder", async () => {
    fs.symlinkSync(
      at("packages", "engine", "src"),
      at("src", "linked"),
      "junction",
    );
    const through = at("src", "linked", "index.ts");
    const watch = open({ program: [entry, through] });
    assert.deepEqual(await watch.emit(), {
      [entry]: "entry",
      [through]: "engine",
    });
    assert.equal(watch.inputs()[through], `realpath:${engine}`);
    assert.equal(watch.inputs()[entry], undefined);
  });

  // 4. A remembered list.
  await ledger.rowAsync("a joined source without a transform", async () => {
    const watch = open({
      compilers: [],
      packages: () => ({ sources: [] }),
      program: [entry, engine],
      remembers: true,
    });
    for (const listings of [1, 2]) {
      assert.equal(await watch.emit(), null);
      assert.equal(watch.calls.listings, listings);
    }
  });
  ledger.throwIfFailed("combined workspace emits");
}
