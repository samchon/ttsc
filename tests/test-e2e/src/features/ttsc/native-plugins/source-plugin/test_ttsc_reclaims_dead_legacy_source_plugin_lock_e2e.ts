import nodeChildProcessForTrace from "node:child_process";
import os from "node:os";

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
  inspectPluginBuildLock,
  path,
} from "../../../../internal/ttsc/internal/source-build";

const child_process = { ...nodeChildProcessForTrace, ...E2eProcessTrace };

/**
 * Verifies ttsc e2e: reclaims a dead legacy source-plugin owner.
 *
 * The hang report reached the CLI through package plugin discovery and then
 * stalled in the shared source-plugin cache. The lower-level lock test pins the
 * helper branch; this e2e keeps the launcher/loadProjectPlugins path honest by
 * running `ttsc -p tsconfig.json --noEmit` against the same abandoned lock.
 *
 * 1. Let a first CLI run build the source plugin, so the cache entry is the one
 *    the launcher keys this project to, then replace its binary with an old
 *    `.lock` directory whose same-host owner process has exited.
 * 2. Run the real local `ttsc` launcher with that cache directory.
 * 3. Assert the CLI exits successfully and reports reclaiming the abandoned lock
 *    instead of waiting for the ordinary admission budget.
 *
 * @evidence contracts/testing.md#behavioral-verification The real ttsc noEmit launcher must discover the source plugin, reclaim its seeded dead legacy lock, build the missing binary and exit zero with both reclamation and build diagnostics.
 * @evidence contracts/testing.md#independent-expectations A successfully exited same-host child establishes the dead owner, explicit aged owner bytes establish legacy state, and independent CLI status plus named stderr messages distinguish successful recovery from merely accepting the configuration.
 * @evidence contracts/testing.md#distinguishing-cases The initially selected key is deliberately stripped of its binary and v3 history before an old legacy owner is created. This owns launcher/discovery-to-lock recovery, while direct fake-tool admission and pure owner policies have separate tests.
 * @evidence contracts/testing.md#execution-ownership The standalone entry copies the go-source-plugin consumer and seeds its own publication. The compact boundary lends its joined producer, exact published executable and original environment to the same CLI recovery path.
 * @evidence contracts/e2e.md#necessary-boundary Package plugin discovery and CLI execution must actually reach the abandoned-key recovery path; direct lock inspection or builder calls cannot detect a launcher that bypasses or miskeys that connection.
 * @evidence contracts/e2e.md#shared-execution Both callers use the exact path returned by an earlier source build. The compact caller lends its published artifact, so only standalone execution adds a seed build.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Private consumer/cache paths own the intentionally removed binary and lock histories; the ambient environment is not changed. The seed process exits synchronously before recording its PID, and the CLI spawn completes before assertions; no warm artifact may bypass the missing-binary premise.
 * @evidence contracts/e2e.md#preserved-coverage The exited seed, zero CLI status and named diagnostics remain. The case additionally verifies the old owner is absent, the exact binary path is republished and lock inspection is released.
 */
export function test_ttsc_reclaims_dead_legacy_source_plugin_lock_e2e(prepared?: {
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
  const lockDir = path.dirname(binary) + ".lock";
  fs.unlinkSync(binary);
  fs.rmSync(lockDir, { force: true, recursive: true });
  fs.rmSync(lockDir + ".v3", { force: true, recursive: true });
  fs.mkdirSync(lockDir, { recursive: true });
  fs.mkdirSync(lockDir + ".legacy-candidate-" + "0".repeat(32));
  const exited = child_process.spawnSync(process.execPath, ["-e", ""], {
    windowsHide: true,
  });
  assert.ifError(exited.error);
  assert.equal(exited.signal, null);
  assert.equal(exited.status, 0);
  assert.ok(Number.isSafeInteger(exited.pid) && exited.pid > 0);
  assert.throws(() => process.kill(exited.pid, 0), { code: "ESRCH" });
  fs.writeFileSync(
    path.join(lockDir, "owner.json"),
    `${JSON.stringify({ hostname: os.hostname(), pid: exited.pid })}\n`,
    "utf8",
  );
  const old = new Date(Date.now() - 120_000);
  fs.utimesSync(lockDir, old, old);

  // The launcher must observe the legacy directory and establish its fence.
  const result = check();
  assert.match(result.stderr, /reclaiming abandoned source plugin/);
  assert.match(result.stderr, /building source plugin "go-source-plugin"/);
  assert.ok(fs.statSync(binary).isFile());
  assert.deepEqual(inspectPluginBuildLock(lockDir), { state: "released" });
}
