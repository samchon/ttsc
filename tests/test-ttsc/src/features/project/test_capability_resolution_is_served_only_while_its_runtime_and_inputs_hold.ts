import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import {
  resolveCapabilityPluginResolution,
  resolveCapabilityPlugins,
} from "../../../../../packages/ttsc/src/plugin/resolveCapabilityPlugins";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies a later process is served a recorded capability resolution only
 * while the runtime that produced it and the files it read still hold.
 *
 * An editor asks for its plugins on every start. The recorded answer replaces a
 * whole plugin load, so a runtime the record cannot name, such as a wrapper or
 * one with a startup file, must neither be served nor leave a record.
 *
 * 1. Resolve twice and count the loads, each of which locates the native helper.
 * 2. Move the configuration and the runtime; the earlier result expires and the
 *    next resolution loads once.
 * 3. Resolve under each runtime no record can name, without a helper, and with a
 *    broken and an absent configuration.
 *
 * @evidence contracts/testing.md#behavioral-verification The production resolver, loader and record store work on a real project; the result's own freshness query is asked after each edit.
 * @evidence contracts/testing.md#independent-expectations The number of loads follows from what moved between two resolutions.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged, an edited and a restored configuration, a replaced runtime, a heap size against an untrusted option, a relative runtime, a wrapper, Bun, a Node without hooks, a runtime that fails, a missing helper, an unreadable configuration and an absent one.
 * @evidence contracts/testing.md#execution-ownership A unit over one private project and cache; runtime probes are answered here, and a project without plugins evaluates no descriptor.
 */
export function test_capability_resolution_is_served_only_while_its_runtime_and_inputs_hold(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-capability-resolution-"),
  );
  TestProject.writeFiles(root, {
    "project/package.json": '{"private":true}',
    "project/tsconfig.json": '{"files":[]}',
    "tools/node": "authored node",
    "tools/other": "authored other",
  });
  const cwd = path.join(root, "project");
  const tsconfig = path.join(cwd, "tsconfig.json");
  const node = path.join(root, "tools", "node");
  const other = path.join(root, "tools", "other");
  AuthoredGoTool.settle();
  const evaluator = new AuthoredDescriptorEvaluator(() => undefined);
  const resolve = (
    env: NodeJS.ProcessEnv = {},
    helper: string | null = "helper",
  ) => {
    let loads = 0;
    const result = evaluator.run(() =>
      resolveCapabilityPluginResolution(
        { capability: "lsp", cwd, tsconfig: "tsconfig.json" },
        {
          binary: () => {
            ++loads;
            return helper;
          },
          env: SidecarEnvironment.merge(process.env, {
            NODE_OPTIONS: undefined,
            TTSC_CACHE_DIR: path.join(root, "cache"),
            TTSC_NODE_BINARY: node,
            ...env,
          }),
        },
      ),
    );
    return {
      current: () => evaluator.run(() => result.isCurrent()),
      loads,
      result,
    };
  };

  const first = resolve();
  assert.equal(first.result.status, "resolved");
  assert.deepEqual(first.result.plugins, []);
  assert.equal(first.loads, 1);
  assert.equal(first.current(), true);
  const second = resolve();
  assert.equal(second.loads, 0);
  assert.equal(second.result.status, "resolved");
  assert.equal(second.current(), true);
  assert.equal(resolve({ TTSC_UNIT_VALUE: "1" }).loads, 1);
  // A heap size loads no code, so it only selects a record of its own (#2290).
  const heap = { NODE_OPTIONS: "--max-old-space-size=4096" };
  assert.deepEqual([resolve(heap).loads, resolve(heap).loads], [1, 0]);

  const text = fs.readFileSync(tsconfig);
  fs.writeFileSync(tsconfig, '{"files":[],"include":[]}');
  assert.equal(second.current(), false, "edited configuration");
  const edited = resolve();
  assert.equal(edited.loads, 1);
  assert.equal(edited.current(), true);
  assert.equal(second.current(), false, "a new record is not the old answer");
  fs.writeFileSync(tsconfig, text);
  assert.equal(edited.current(), false);
  assert.equal(resolve().loads, 1);

  const kept = resolve();
  assert.equal(kept.loads, 0);
  fs.writeFileSync(node, "authored NODE");
  assert.equal(kept.current(), false, "replaced runtime");
  assert.equal(resolve().loads, 1);

  const unnamed: [
    name: string,
    env: NodeJS.ProcessEnv,
    probe?: Parameters<typeof AuthoredDescriptorEvaluator.runtime>,
  ][] = [
    ["an untrusted option", { NODE_OPTIONS: "--conditions=unit" }],
    ["a relative runtime", { TTSC_NODE_BINARY: "node" }],
    ["a wrapper", { TTSC_NODE_BINARY: other }, [node]],
    ["Bun", { TTSC_NODE_BINARY: other }, [other, { bun: true }]],
    [
      "a Node without hooks",
      { TTSC_NODE_BINARY: other },
      [other, { registerHooks: false }],
    ],
    ["a missing runtime", { TTSC_NODE_BINARY: path.join(root, "absent") }],
  ];
  const ledger = new TestFailureLedger();
  for (const [index, [name, env, probe]] of unnamed.entries())
    ledger.row(name, () => {
      // Each row is another executable, which no earlier probe has answered.
      fs.writeFileSync(other, `authored other ${index}`);
      evaluator.probe = ({ binary }) =>
        probe !== undefined && binary === other
          ? AuthoredDescriptorEvaluator.runtime(...probe)
          : undefined;
      for (const pass of [1, 2]) {
        const uncached = resolve(env);
        assert.equal(uncached.loads, 1, `pass ${pass}`);
        assert.equal(uncached.result.status, "resolved");
        assert.equal(uncached.current(), false);
      }
    });
  evaluator.probe = () => undefined;
  ledger.throwIfFailed("a runtime no record can name was served one");

  const bare = resolve({ TTSC_UNIT_VALUE: "2" }, null);
  assert.equal(bare.result.status, "unavailable");
  assert.equal(bare.current(), false);
  const last = resolve();
  assert.equal(last.loads, 0, "the runtime above changed nothing kept");
  assert.equal(last.current(), true);
  fs.writeFileSync(tsconfig, "{");
  const broken = resolve();
  assert.equal(broken.result.status, "unavailable");
  assert.deepEqual(broken.result.plugins, []);
  assert.equal(broken.current(), false);
  fs.rmSync(tsconfig);
  assert.equal(last.current(), false, "no configuration");
  assert.equal(resolve().result.status, "unavailable");
  assert.deepEqual(
    resolveCapabilityPlugins({
      capability: "lsp",
      cwd,
      tsconfig: "tsconfig.json",
    }),
    [],
  );
}
