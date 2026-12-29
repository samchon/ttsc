import { TestProject } from "@ttsc/testing";
import nodeChildProcessForTrace from "node:child_process";

import { E2eProcessTrace } from "../../../../../../utils/src/E2eProcessTrace";
import { ProjectFixtures } from "../../../../internal/ttsc/internal/ProjectFixtures";
import {
  goPath,
  spawn,
  ttscBin,
} from "../../../../internal/ttsc/internal/plugin-corpus";
import {
  assert,
  fs,
  path,
  pluginBuildLock,
} from "../../../../internal/ttsc/internal/source-build";

const child_process = { ...nodeChildProcessForTrace, ...E2eProcessTrace };

/**
 * Verifies ttsc e2e: reclaims a dead source-plugin owner.
 *
 * The hang report reached the CLI through package plugin discovery and then
 * stalled in the shared source-plugin cache. The lower-level lock test pins the
 * helper branch; this e2e keeps the launcher/loadProjectPlugins path honest by
 * running `ttsc -p tsconfig.json --noEmit` against the same abandoned lock.
 *
 * 1. Let a first CLI run build the source plugin, so the cache entry is the one
 *    the launcher keys this project to. Remove its binary, and let another
 *    process take the key's lock and exit without a release.
 * 2. Run the real local `ttsc` launcher with that cache directory.
 * 3. Assert the CLI exits successfully and reports reclaiming the abandoned lock
 *    instead of waiting for the ordinary admission budget.
 *
 * @evidence contracts/testing.md#behavioral-verification The real ttsc noEmit launcher must discover the source plugin, reclaim the lock its dead owner left, build the missing binary and exit zero with both reclamation and build diagnostics.
 * @evidence contracts/testing.md#independent-expectations A successfully exited same-host child took the lock itself, its pid stands in the record and is absent, and independent CLI status plus named stderr messages distinguish successful recovery from merely accepting the configuration.
 * @evidence contracts/testing.md#distinguishing-cases The initially selected key is deliberately stripped of its binary and lock history before the dead owner takes it. This owns launcher/discovery-to-lock recovery, while direct fake-tool admission and pure owner policies have separate tests.
 * @evidence contracts/testing.md#execution-ownership The standalone entry copies the go-source-plugin consumer and seeds its own publication. The compact boundary lends its joined producer, exact published executable and original environment to the same CLI recovery path.
 * @evidence contracts/e2e.md#necessary-boundary Package plugin discovery and CLI execution must actually reach the abandoned-key recovery path; direct lock inspection or builder calls cannot detect a launcher that bypasses or miskeys that connection.
 * @evidence contracts/e2e.md#shared-execution Both callers use the exact path returned by an earlier source build. The compact caller lends its published artifact, so only standalone execution adds a seed build.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Private consumer/cache paths own the intentionally removed binary and lock histories; the ambient environment is not changed. The process that takes the lock exits before the CLI starts, and the CLI spawn completes before assertions; no warm artifact may bypass the missing-binary premise.
 * @evidence contracts/e2e.md#preserved-coverage The exited seed, zero CLI status and named diagnostics remain. The case additionally verifies the old owner is absent, the exact binary path is republished and lock inspection is released.
 */
export function test_ttsc_reclaims_dead_source_plugin_lock_e2e(prepared?: {
  root: string;
  binary: string;
  env: NodeJS.ProcessEnv;
}): void {
  const root = prepared?.root ?? ProjectFixtures.copy("go-source-plugin");
  const cacheDir = path.join(root, "cache");
  const env = prepared?.env ?? { TTSC_CACHE_DIR: cacheDir, PATH: goPath() };
  const check = () => {
    const result = spawn(ttscBin, ["-p", "tsconfig.json", "--noEmit"], {
      cwd: root,
      env,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.status, 0, result.stderr);
    return result;
  };
  const binary =
    prepared?.binary ??
    (() => {
      check();
      const binaryName = process.platform === "win32" ? "plugin.exe" : "plugin";
      const plugins = path.join(cacheDir, "plugins");
      const binaries = fs
        .readdirSync(plugins, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(plugins, entry.name, binaryName))
        .filter((candidate) => fs.existsSync(candidate));
      assert.equal(binaries.length, 1, "the seed run built one source plugin");
      return binaries[0]!;
    })();
  const entry = path.dirname(binary);
  const lock = pluginBuildLock(entry);
  fs.unlinkSync(binary);
  fs.rmSync(lock.directory, { force: true, recursive: true });
  const exited = child_process.spawnSync(
    process.execPath,
    [
      "-e",
      'if (typeof require(process.argv[1]).pluginBuildLock(process.argv[2]).acquire() === "string") process.exit(3);',
      path.join(
        TestProject.WORKSPACE_ROOT,
        "packages/ttsc/lib/plugin/internal/source/pluginBuildLock.js",
      ),
      entry,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  assert.ifError(exited.error);
  assert.equal(exited.signal, null);
  assert.equal(exited.status, 0, exited.stderr);
  assert.ok(Number.isSafeInteger(exited.pid) && exited.pid > 0);
  assert.throws(() => process.kill(exited.pid, 0), { code: "ESRCH" });
  const owner = path.join(lock.directory, "current", "owner.json");
  assert.equal(JSON.parse(fs.readFileSync(owner, "utf8")).pid, exited.pid);

  const result = check();
  assert.match(result.stderr, /reclaiming abandoned source plugin/);
  assert.match(result.stderr, /building source plugin "go-source-plugin"/);
  assert.ok(fs.statSync(binary).isFile());
  assert.deepEqual(lock.inspect(), { state: "released" });
}
