import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { TestProject } from "../../../../utils/src/TestProject";
import { TestRunRoot } from "../../../../utils/src/TestRunRoot";

/**
 * Verifies a test run owns one temporary root that it, or the next run after
 * its owner dies, removes.
 *
 * 1. Seed run roots owned by an exited process, a live process and nobody.
 * 2. Bind a run in a real child, write into its root and let it exit.
 * 3. Bind a run that retains an allocation, then bind another run after it.
 * 4. Bind a descendant that inherits the root and allocates nothing new.
 *
 * @evidence contracts/testing.md#behavioral-verification Real Node children bind, allocate, retain and exit; the parent reads the surviving directories and the children's reported environment.
 * @evidence contracts/testing.md#independent-expectations The exited child's pid, the live child's pid and the fresh unowned directory fix which seeded roots are abandoned. A run without a retention must leave nothing; a retaining run keeps its root until a later run binds after it exits.
 * @evidence contracts/testing.md#distinguishing-cases An exited owner, a live owner and a fresh root without an owner are swept differently. An ordinary exit and a retaining exit differ, and an inherited root contrasts with a newly owned one.
 * @evidence contracts/testing.md#execution-ownership The unit owns every child and the seeded parent; the live owner is killed and joined, and finally removes the parent.
 */
export async function test_test_run_root_reclaims_only_abandoned_runs(): Promise<void> {
  const parent = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-run-root-sweep-"),
  );
  const live = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
    windowsHide: true,
  });
  try {
    const exited = spawnSync(process.execPath, ["-e", "process.pid"], {
      windowsHide: true,
    });
    assert.ifError(exited.error);
    const seed = (name: string, pid?: number): string => {
      const root = path.join(parent, `ttsc-test-run-${name}`);
      fs.mkdirSync(root);
      fs.writeFileSync(path.join(root, "input.txt"), name);
      if (pid !== undefined)
        fs.writeFileSync(path.join(root, "owner.pid"), String(pid));
      return root;
    };
    const dead = seed("dead", exited.pid);
    const running = seed("live", live.pid);
    const unowned = seed("unowned");
    const foreign = path.join(parent, "foreign");
    fs.mkdirSync(foreign);

    const bind = (script: string, env: NodeJS.ProcessEnv = {}) => {
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          pathToFileURL(
            path.join(
              TestProject.WORKSPACE_ROOT,
              "config/register-typescript-loader.mjs",
            ),
          ).href,
          "--input-type=module",
          "-e",
          [
            "import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';",
            `const { TestRunRoot } = await import(${JSON.stringify(
              pathToFileURL(
                path.join(TestProject.TEST_PACKAGE_ROOT, "src/TestRunRoot.ts"),
              ).href,
            )});`,
            `const root = TestRunRoot.bind(process.env, ${JSON.stringify(parent)});`,
            script,
            "console.log(JSON.stringify({ root, tmpdir: os.tmpdir() }));",
          ].join("\n"),
        ],
        {
          cwd: TestProject.WORKSPACE_ROOT,
          env: { ...process.env, [TestRunRoot.ENV]: undefined, ...env },
          encoding: "utf8",
          windowsHide: true,
        },
      );
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout.trim()) as {
        root: string;
        tmpdir: string;
      };
    };

    const ordinary = bind(
      "fs.writeFileSync(path.join(os.tmpdir(), 'output.txt'), 'run');",
    );
    assert.equal(path.dirname(ordinary.root), parent);
    assert.equal(ordinary.tmpdir, ordinary.root);
    assert.equal(fs.existsSync(ordinary.root), false);
    assert.equal(fs.existsSync(dead), false, "an exited owner's root is swept");
    assert.equal(
      fs.readFileSync(path.join(running, "input.txt"), "utf8"),
      "live",
    );
    assert.equal(
      fs.readFileSync(path.join(unowned, "input.txt"), "utf8"),
      "unowned",
    );
    assert.equal(fs.statSync(foreign).isDirectory(), true);

    const retaining = bind(
      [
        "const kept = fs.mkdtempSync(path.join(root, 'kept-'));",
        "TestRunRoot.recordRetention(fs.realpathSync.native(kept), 'a reader may remain');",
      ].join("\n"),
    );
    assert.match(
      fs.readFileSync(path.join(retaining.root, "retained.log"), "utf8"),
      /\ta reader may remain\n$/,
    );
    const later = bind("");
    assert.equal(
      fs.existsSync(retaining.root),
      false,
      "a later run reclaims the retained root of an exited owner",
    );
    assert.equal(fs.existsSync(later.root), false);

    const owned = fs.mkdtempSync(path.join(parent, "ttsc-test-run-owner-"));
    const inherited = bind("", { [TestRunRoot.ENV]: owned });
    assert.equal(inherited.root, owned);
    assert.equal(fs.statSync(owned).isDirectory(), true);
    assert.deepEqual(
      fs
        .readdirSync(parent)
        .filter((name) => name.startsWith("ttsc-test-run-"))
        .sort(),
      [
        "ttsc-test-run-live",
        path.basename(owned),
        "ttsc-test-run-unowned",
      ].sort(),
    );
  } finally {
    live.kill();
    if (live.exitCode === null && live.signalCode === null)
      await new Promise((resolve) => live.once("exit", resolve));
  }
}
