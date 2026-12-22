import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { TtsxNodeOptions } from "../../../../../packages/ttsc/src/internal/TtsxNodeOptions";
import { PluginDescriptorEvaluationCache } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginDescriptorEvaluationCache";
import { TestProject } from "../../../../utils/src/TestProject";

interface IActorReport {
  alternateCwdProved?: boolean;
  alternateHomeProbes?: number;
  capabilities: {
    bun: boolean;
    executable?: string;
    registerHooks: boolean;
  };
  capabilityAuthority: string | null;
  capabilityCacheHit: boolean | null;
  capabilityIsCurrent: boolean;
  capabilityProbes: number;
  descriptorCacheHit: boolean;
  descriptorDifferentHomeRefused?: boolean;
  descriptorEvaluated: boolean;
  descriptorInputs: string[];
  descriptorLocation: string | null;
  descriptorObservationsComplete: boolean | null;
  descriptorReadFailure?: string;
  descriptorWriteAttempted: boolean;
  resolutionFile: string | null;
  runtimeAuthorityReason: string | null;
  runtimeProved: boolean | null;
}

/**
 * Verifies the descriptor, runtime-capability and capability-resolution caches
 * serve a later process under accepted `NODE_OPTIONS`, and no process under
 * others.
 *
 * A sandbox can set `NODE_OPTIONS=--require=<preload>` on every process, and a
 * machine can export a heap size. `TrustedNodeOptions.key` decides which
 * options the caches accept, and
 * `test_trustednodeoptions_parses_node_options_env_rules` proves its rules
 * without a process. This case proves that the three caches follow that
 * decision, and that the children observe the same startup graph.
 *
 * 1. Seed all three caches under a heap flag beside a trusted preload that loads
 *    builtins, a helper and a file its working directory names. A probe under
 *    another home or working directory must prove nothing.
 * 2. Launch again and expect three hits, then launch as a child of ttsx and expect
 *    the user's graph without ttsx's own preloads.
 * 3. Edit, restore and shadow the helper, and expect the entry to follow.
 * 4. Seed under options that load no code, without a trust list.
 * 5. Launch under an untrusted preload, and expect a complete evaluation that no
 *    cache serves or keeps.
 *
 * @evidence contracts/testing.md#behavioral-verification Real Node launches run the descriptor evaluator, the runtime probe and capability resolution with real preloads, and the parent reads the entries they published.
 * @evidence contracts/testing.md#independent-expectations Expected hits, probe counts, recorded files and refusals follow from which files each launch loads and which of them changed in between.
 * @evidence contracts/testing.md#distinguishing-cases Covers a repeated launch, a ttsx child, an edited and a restored helper, a new candidate that takes precedence, another home and working directory, options without a preload, and an untrusted preload.
 * @evidence contracts/testing.md#execution-ownership Unit test owning temp files and six fresh Node source actors through register-unit-loader.mjs without building native artifacts, installing consumers or starting a product host.
 */
export function test_descriptor_and_capability_caches_accept_only_trusted_builtin_preloads(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-trusted-preload-cache-"),
  );
  const cacheDir = path.join(root, "cache");
  const projectDir = path.join(root, "project");
  const alternate = path.join(root, "alternate");
  const traceDir = path.join(root, "trace");
  const write = (name: string, text: string): string => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return fs.realpathSync.native(file);
  };
  // The preload helper's type is determined by this owned scope. Proving a
  // missing manifest in the shared system temp directory would depend on
  // metadata changed by any other process creating a temporary file there.
  const fixtureManifest = write("package.json", '{"type":"commonjs"}');
  write("project/tsconfig.json", '{"compilerOptions":{}}');
  write("project/package.json", '{"name":"trusted-preload-fixture"}');
  const pluginFile = write(
    "project/plugin.cjs",
    'module.exports = { name: "trusted-preload-fixture", hostInputHashes: {} };\n',
  );
  const helperSource = "module.exports = { version: 1 };\n";
  const helper = write("preloads/local-helper.js", helperSource);
  const workspaceHelper = write(
    "project/cwd-helper.cjs",
    "module.exports = 1;\n",
  );
  write("alternate/cwd-helper.cjs", "module.exports = 2;\n");
  const untrusted = write("preloads/untrusted.cjs", 'require("node:path");\n');
  const preload = write(
    "preloads/trusted.cjs",
    [
      '"use strict";',
      'require("node:worker_threads");',
      'require("node:net");',
      'process.binding("tcp_wrap");',
      'require("./local-helper");',
      "try {",
      '  require(require("node:path").join(process.cwd(), "cwd-helper.cjs"));',
      "} catch {}",
      "",
    ].join("\n"),
  );

  const actor = fileURLToPath(
    new URL("../../internal/trusted-preload-cache-actor.ts", import.meta.url),
  );
  const loader = new URL(
    "../../../../../config/register-unit-loader.mjs",
    import.meta.url,
  ).href;
  const runtimeHookPreload = fileURLToPath(
    new URL(
      "../../../../../packages/ttsc/lib/launcher/internal/runtimeHookPreload.js",
      import.meta.url,
    ),
  );
  const ttscPackageRoot = fs.realpathSync.native(
    fileURLToPath(new URL("../../../../../packages/ttsc", import.meta.url)),
  );
  const launch = (
    environment: NodeJS.ProcessEnv,
    mode: "evaluate" | "seed",
    ...alternates: string[]
  ): IActorReport => {
    fs.rmSync(traceDir, { recursive: true, force: true });
    fs.mkdirSync(traceDir, { recursive: true });
    const result = childProcess.spawnSync(
      process.execPath,
      [
        "--import",
        loader,
        actor,
        cacheDir,
        projectDir,
        "tsconfig.json",
        pluginFile,
        mode,
        ...alternates,
      ],
      {
        cwd: projectDir,
        encoding: "utf8",
        env: SidecarEnvironment.merge(process.env, {
          NODE_OPTIONS: undefined,
          TTSC_CACHE_DIR: cacheDir,
          TTSC_CACHE_TRUSTED_PRELOADS: preload,
          TTSC_E2E_TRACE: traceDir,
          TTSX_NODE_OPTIONS_RECORD: undefined,
          ...environment,
        }),
        windowsHide: true,
      },
    );
    assert.equal(result.error, undefined, result.stderr);
    assert.equal(
      result.status,
      0,
      `actor ended with ${String(result.status ?? result.signal)}:\n${result.stdout}\n${result.stderr}`,
    );
    return JSON.parse(result.stdout) as IActorReport;
  };
  const stored = (report: IActorReport) =>
    PluginDescriptorEvaluationCache.read(report.descriptorLocation!);
  const assertSeeded = (report: IActorReport): void => {
    assert.notEqual(report.descriptorLocation, null);
    assert.equal(report.descriptorCacheHit, false);
    assert.equal(report.descriptorObservationsComplete, true);
    assert.equal(report.descriptorWriteAttempted, true);
    assert.notEqual(stored(report), null, "the published answer must hold");
    assert.equal(report.capabilityProbes, 1);
    assert.equal(report.runtimeProved, true);
    assert.notEqual(report.capabilityAuthority, null);
    assert.equal(report.capabilityAuthority, report.resolutionFile);
    assert.equal(report.capabilityCacheHit, false);
  };

  // 1. All three caches are empty.
  const options = `--max-old-space-size=4096 --require=${JSON.stringify(preload)}`;
  const seeded = launch({ NODE_OPTIONS: options }, "seed", alternate);
  assertSeeded(seeded);
  assert.deepEqual(seeded.capabilities, {
    bun: false,
    executable: path.resolve(process.execPath),
    registerHooks: true,
  });
  for (const file of [preload, helper, workspaceHelper, fixtureManifest])
    assert.ok(
      seeded.descriptorInputs.includes(file),
      `the evaluation must record ${file}`,
    );
  assert.ok(
    !seeded.descriptorInputs.includes(path.resolve(root, "..", "package.json")),
    "the fixture's package scope must end the preload's manifest search",
  );
  assert.equal(seeded.descriptorDifferentHomeRefused, true);
  assert.equal(seeded.alternateHomeProbes, 1);
  assert.equal(
    seeded.alternateCwdProved,
    false,
    "a child that loads another startup graph must not publish its answer",
  );

  // 2. Nothing changed.
  const repeated = launch({ NODE_OPTIONS: options }, "evaluate");
  assert.equal(repeated.descriptorLocation, seeded.descriptorLocation);
  assert.equal(
    repeated.descriptorCacheHit,
    true,
    repeated.descriptorReadFailure,
  );
  assert.equal(repeated.descriptorEvaluated, false);
  assert.equal(repeated.capabilityProbes, 0);
  assert.equal(repeated.runtimeProved, true);
  assert.equal(repeated.capabilityAuthority, seeded.capabilityAuthority);
  assert.equal(repeated.capabilityCacheHit, true);
  assert.equal(repeated.capabilityIsCurrent, true);

  const nested = launch(
    TtsxNodeOptions.give(
      { NODE_OPTIONS: options },
      `${options} --require ${JSON.stringify(runtimeHookPreload)}`,
    ),
    "evaluate",
  );
  assert.equal(nested.descriptorEvaluated, true);
  assert.equal(nested.descriptorObservationsComplete, true);
  assert.notEqual(stored(nested), null);
  assert.equal(
    nested.capabilityProbes,
    0,
    "a child of ttsx must share the capability answer of a plain launch",
  );
  for (const report of [seeded, nested]) {
    assert.ok(report.descriptorInputs.includes(preload));
    assert.ok(report.descriptorInputs.includes(helper));
    assert.deepEqual(
      report.descriptorInputs.filter((input) =>
        path.resolve(input).startsWith(`${ttscPackageRoot}${path.sep}`),
      ),
      [],
      "ttsc's own modules are no input of a user's descriptor",
    );
  }

  // 3. The located entry follows its helper, before any new process starts.
  write("preloads/local-helper.js", "module.exports = { version: 2 };\n");
  assert.equal(stored(seeded), null);
  write("preloads/local-helper.js", helperSource);
  assert.notEqual(stored(seeded), null);
  const preferred = write("preloads/local-helper", helperSource);
  const redirected = launch({ NODE_OPTIONS: options }, "evaluate");
  assert.equal(
    redirected.descriptorCacheHit,
    false,
    "a new candidate that takes precedence must miss although no file changed",
  );
  assert.ok(redirected.descriptorInputs.includes(preferred));
  assert.ok(!redirected.descriptorInputs.includes(helper));
  assert.notEqual(stored(redirected), null);
  assert.equal(redirected.capabilityProbes, 1);
  assert.equal(redirected.runtimeProved, true);
  assert.notEqual(redirected.capabilityAuthority, seeded.capabilityAuthority);
  assert.equal(redirected.capabilityCacheHit, false);

  // 4. A heap size names no startup file, so no consent is needed.
  assertSeeded(
    launch(
      {
        NODE_OPTIONS: "--max-old-space-size=4096 --no-warnings",
        TTSC_CACHE_TRUSTED_PRELOADS: undefined,
      },
      "seed",
    ),
  );

  // 5. Refusing a cache must not refuse the evaluation or its observations.
  const refused = launch(
    { NODE_OPTIONS: `--require=${JSON.stringify(untrusted)}` },
    "evaluate",
  );
  assert.equal(refused.descriptorLocation, null);
  assert.equal(refused.descriptorEvaluated, true);
  assert.equal(refused.descriptorObservationsComplete, true);
  assert.equal(refused.capabilityProbes, 1);
  assert.equal(refused.runtimeProved, false);
  assert.equal(refused.capabilityAuthority, null);
  assert.equal(refused.resolutionFile, null);
  assert.equal(refused.runtimeAuthorityReason, "node-options");
}
