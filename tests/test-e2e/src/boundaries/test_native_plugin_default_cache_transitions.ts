import { TestProject } from "@ttsc/testing";
import os from "node:os";

import { test_ttsc_reclaims_dead_legacy_source_plugin_lock_e2e } from "../features/ttsc/native-plugins/source-plugin/test_ttsc_reclaims_dead_legacy_source_plugin_lock_e2e";
import { ProjectFixtures } from "../internal/ttsc/internal/ProjectFixtures";
import { SHARED_GO_BUILD_CACHE_DIR } from "../internal/ttsc/internal/plugin-cache";
import {
  assert,
  fs,
  path,
  pluginCacheEntryDirs,
  ttscBin,
} from "../internal/ttsc/internal/plugin-corpus";

/**
 * Verifies real source-plugin preparation and publication through one cache.
 *
 * 1. Join two cold emitters with separate output roots and one plugin cache.
 * 2. Emit unchanged, edit Go, then emit again through a fresh content key.
 * 3. Prepare another revision without emitting and consume its publication.
 * 4. Reject broken Go and TypeScript inputs, then recover an abandoned owner.
 *
 * @evidence contracts/testing.md#behavioral-verification Two real launcher processes emit independently and publish one executable. An unchanged input reuses it, different Go outputs publish different executables, prepare produces no dist directory, syntax errors preserve both diagnostics and a real exited lock owner is reclaimed.
 * @evidence contracts/testing.md#independent-expectations The authored uppercase transform defines PLUGIN, [PLUGIN] and (PLUGIN). The empty installation chooses the workspace cache. An invalid Go declaration and string-to-number assignment independently require a build failure and TS2322.
 * @evidence contracts/testing.md#distinguishing-cases Two default launchers share the empty installation. Unchanged launch, changed-source emit, cold prepare, warm emit, failed publication with an explicit cache and stale lock each have a different authored input or expected effect.
 * @evidence contracts/testing.md#execution-ownership The native compatibility runner awaits both direct cold emitters before the dependent cache epochs. The lock donor owns the actual dead PID, binary republication and release checks.
 * @evidence contracts/e2e.md#necessary-boundary Separate Node launchers must agree on a real Go executable and compiler output across publication, reuse and refusal. Key and transaction policy units do not observe those connections.
 * @evidence contracts/e2e.md#shared-execution Two copies share one cold cache and Go object storage. Later work changes only a productive Go branch, a failing source or a lock owner within the established fixture.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity TestProject tracks the outer copy and its nested consumer in the inherited system temporary directory. Both resolve the same initially empty installation. The successful launches join before their emitted files or source are changed. Intentional failures assert normal exit and preserve previous publications.
 * @evidence contracts/e2e.md#preserved-coverage Preserves cold and warm default cache placement, concurrent successful outputs, edited output, prepare without emit, numeric dual-diagnostic failure and actual public abandoned-owner recovery. The holder and waiter scenarios separately observe admission under a live owner.
 */
export async function test_native_plugin_default_cache_transitions(): Promise<void> {
  // The checkout's workspace marker outranks an empty installation, so put
  // both projects outside the checkout. The nested project shares the default
  // installation without an explicit writer racing the installation marker.
  const root = ProjectFixtures.copy(
    "go-source-plugin",
    process.env.E2E_INHERITED_TMPDIR ?? os.tmpdir(),
  );
  const sibling = ProjectFixtures.copy("go-source-plugin", root);
  const modules = path.join(root, "node_modules");
  fs.mkdirSync(modules);
  assert.deepEqual(fs.readdirSync(modules), []);
  const cache = path.join(modules, ".cache", "ttsc");
  const pluginCache = path.join(cache, "plugins");
  const output = (owner: string) => path.join(owner, "dist", "main.js");
  assert.equal(fs.existsSync(pluginCache), false);
  for (const owner of [root, sibling])
    assert.equal(fs.existsSync(output(owner)), false);

  const env = {
    PATH: path.join(root, "unavailable-path"),
    TTSC_CACHE_DIR: "",
    TTSC_GO_BINARY: "",
    TTSC_GO_CACHE_DIR: SHARED_GO_BUILD_CACHE_DIR,
  };
  const successful = (
    result: ReturnType<typeof TestProject.spawn>,
    phase: string,
  ): string => {
    assert.ifError(result.error);
    assert.equal(result.signal, null, phase);
    assert.equal(result.status, 0, phase + ": " + result.stderr);
    return result.stderr;
  };
  const binaryName = process.platform === "win32" ? "plugin.exe" : "plugin";
  const binaryPaths = () =>
    pluginCacheEntryDirs(pluginCache)
      .sort()
      .map((entry) => {
        assert.match(entry, /^[0-9a-f]{32}$/);
        return path.join(pluginCache, entry, binaryName);
      });
  const entries = () => {
    const binaries = binaryPaths();
    for (const binary of binaries) assert.ok(fs.statSync(binary).isFile());
    return binaries;
  };
  const emitted = (owner: string, value: string) =>
    assert.ok(
      fs.readFileSync(output(owner), "utf8").includes(JSON.stringify(value)),
      owner + " must emit " + value,
    );

  const coldResults = await Promise.allSettled(
    [root, sibling].map((cwd) =>
      TestProject.spawnAsync(ttscBin, ["--cwd", cwd, "--emit"], {
        cwd,
        env,
      }),
    ),
  );
  const coldFailures: Error[] = [];
  const coldStderr: string[] = [];
  for (const [index, result] of coldResults.entries()) {
    try {
      if (result.status === "rejected") throw result.reason;
      coldStderr.push(successful(result.value, "cold consumer " + index));
      emitted(index === 0 ? root : sibling, "PLUGIN");
    } catch (cause) {
      coldFailures.push(new Error("Cold consumer " + index, { cause }));
    }
  }
  if (coldFailures.length)
    throw new AggregateError(
      coldFailures,
      "Concurrent source-plugin emit failed",
    );
  assert.match(
    coldStderr.join("\n"),
    /building source plugin "go-source-plugin"/,
  );
  const initial = entries();
  assert.equal(initial.length, 1);
  assert.equal(fs.existsSync(path.join(modules, ".ttsc")), false);
  assert.equal(fs.existsSync(path.join(root, ".ttsc")), false);

  const launch = (args: string[]) =>
    TestProject.spawn(ttscBin, args, { cwd: root, env });
  fs.unlinkSync(output(root));
  const warm = successful(launch(["--cwd", root, "--emit"]), "warm emit");
  assert.doesNotMatch(warm, /building source plugin/);
  emitted(root, "PLUGIN");
  assert.deepEqual(entries(), initial);

  const source = path.join(root, "go-plugin", "main.go");
  const original = fs.readFileSync(source, "utf8");
  const transform =
    /(case "go-uppercase":\r?\n)(\s*)value = strings\.ToUpper\(value\)/;
  const edited = original.replace(
    transform,
    '$1$2value = "[" + strings.ToUpper(value) + "]"',
  );
  assert.notEqual(edited, original);
  fs.writeFileSync(source, edited);
  const changed = successful(launch(["--cwd", root, "--emit"]), "edited emit");
  assert.match(changed, /building source plugin "go-source-plugin"/);
  emitted(root, "[PLUGIN]");
  const afterEdit = entries();
  assert.equal(afterEdit.length, 2);
  assert.ok(afterEdit.includes(initial[0]!));

  fs.unlinkSync(output(root));
  fs.rmdirSync(path.join(root, "dist"));
  fs.writeFileSync(
    source,
    original.replace(
      transform,
      '$1$2value = "(" + strings.ToUpper(value) + ")"',
    ),
  );
  const prepare = launch(["prepare", "--cwd", root]);
  assert.match(successful(prepare, "cold prepare"), /building source plugin/);
  assert.match(prepare.stdout, /ttsc: prepared /);
  assert.equal(fs.existsSync(path.join(root, "dist")), false);
  const prepared = entries();
  assert.equal(prepared.length, 3);
  assert.ok(afterEdit.every((binary) => prepared.includes(binary)));
  const afterPrepare = successful(
    launch(["--cwd", root, "--emit"]),
    "emit after prepare",
  );
  assert.doesNotMatch(afterPrepare, /building source plugin/);
  emitted(root, "(PLUGIN)");
  assert.deepEqual(entries(), prepared);

  // This distinct Go identity has never published. The failed launcher must
  // still deliver the independent TypeScript check alongside its Go error.
  const badSource = path.join(sibling, "go-plugin", "main.go");
  fs.writeFileSync(
    badSource,
    original.replace("package main", "package main\nthis is not valid go;"),
  );
  fs.appendFileSync(
    path.join(sibling, "src", "main.ts"),
    '\nconst wrong: number = "type-error";\nvoid wrong;\n',
  );
  const failure = TestProject.spawn(ttscBin, ["--cwd", sibling, "--emit"], {
    cwd: sibling,
    env: { ...env, TTSC_CACHE_DIR: cache },
  });
  assert.ifError(failure.error);
  assert.equal(failure.signal, null);
  assert.equal(typeof failure.status, "number");
  assert.notEqual(failure.status, 0);
  assert.match(
    failure.stderr,
    /building plugin "go-source-plugin" via "go build" failed/,
  );
  assert.match(failure.stderr, /TS2322/);
  assert.deepEqual(binaryPaths().filter(fs.existsSync), prepared);

  const binary = prepared.find((file) => !afterEdit.includes(file));
  assert.ok(binary);
  test_ttsc_reclaims_dead_legacy_source_plugin_lock_e2e({
    root,
    binary,
    env,
  });
}
