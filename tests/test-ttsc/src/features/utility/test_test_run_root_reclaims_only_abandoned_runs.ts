import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { TestProject } from "../../../../utils/src/TestProject";
import { TestRunRoot } from "../../../../utils/src/TestRunRoot";

/**
 * Verifies a test run owns one temporary root and the fixtures it allocates
 * elsewhere, which it, or the next run after its owner dies, removes.
 *
 * 1. Seed run roots owned by an exited process and nobody, and kill a run that
 *    allocated two fixtures outside its root.
 * 2. While that run counts as live, bind another that leaves a fixture outside its
 *    root as a killed worker would, and let it exit.
 * 3. Let the killed run count as dead with one fixture replaced, bind a run that
 *    retains its allocations, then bind another run after it.
 * 4. Bind a descendant that inherits the root and allocates nothing new.
 *
 * @evidence contracts/testing.md#behavioral-verification Real Node children bind, allocate, retain, exit and die; the parent reads the surviving directories and the children's reported environment.
 * @evidence contracts/testing.md#independent-expectations The exited child's pid, the live child's pid and the fresh unowned directory fix which roots are abandoned. A run without a retention must leave nothing; a retaining run keeps its root and fixture until a later run binds after it exits.
 * @evidence contracts/testing.md#distinguishing-cases An exited owner, a live owner and a fresh root without an owner are swept differently, together with their outside fixtures. A replaced fixture stays where its original would go. An ordinary exit and a retaining exit differ, and an inherited root contrasts with a newly owned one.
 * @evidence contracts/testing.md#execution-ownership The unit owns every child and the seeded parent; the live owner is killed and joined, and the parent goes with this process.
 */
export async function test_test_run_root_reclaims_only_abandoned_runs(): Promise<void> {
  const parent = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-sweep-fixture-"),
  );
  const outside = path.join(parent, "outside");
  const survivors = (): string[] => fs.readdirSync(outside).sort();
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
      const root = path.join(parent, `ttsc-run-${name}`);
      fs.mkdirSync(root);
      fs.writeFileSync(path.join(root, "input.txt"), name);
      if (pid !== undefined)
        fs.writeFileSync(path.join(root, "owner.pid"), String(pid));
      return root;
    };

    const bind = (
      script: string,
      options: { env?: NodeJS.ProcessEnv; killed?: boolean } = {},
    ) => {
      const module = (name: string): string =>
        JSON.stringify(
          pathToFileURL(
            path.join(TestProject.TEST_PACKAGE_ROOT, "src", `${name}.ts`),
          ).href,
        );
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
            `const { TestRunRoot } = await import(${module("TestRunRoot")});`,
            script.includes("TestProject.")
              ? `const { TestProject } = await import(${module("TestProject")});`
              : "",
            `const outside = ${JSON.stringify(outside)};`,
            `const root = TestRunRoot.bind(process.env, ${JSON.stringify(parent)});`,
            script,
            "fs.writeSync(1, JSON.stringify({ root, tmpdir: os.tmpdir() }));",
            options.killed ? "process.kill(process.pid, 'SIGKILL');" : "",
          ].join("\n"),
        ],
        {
          cwd: TestProject.WORKSPACE_ROOT,
          env: { ...process.env, [TestRunRoot.ENV]: undefined, ...options.env },
          encoding: "utf8",
          windowsHide: true,
        },
      );
      assert.ifError(result.error);
      // Windows reports a killed process by its exit code.
      assert.equal(result.status !== 0, !!options.killed, result.stderr);
      return JSON.parse(result.stdout) as { root: string; tmpdir: string };
    };

    const killed = bind(
      "for (const name of ['killed-', 'replaced-']) TestProject.tmpdir(name, outside);",
      { killed: true },
    );
    const abandoned = survivors();
    assert.equal(abandoned.length, 2, "a killed run leaves its fixtures");
    // A process id can be used again, so the killed owner's own is not kept.
    const owner = path.join(killed.root, "owner.pid");
    fs.writeFileSync(owner, String(live.pid));

    const dead = seed("dead", exited.pid);
    const unowned = seed("unowned");
    const foreign = path.join(parent, "foreign");
    fs.mkdirSync(foreign);

    const ordinary = bind(
      [
        "fs.writeFileSync(path.join(os.tmpdir(), 'output.txt'), 'run');",
        "const location = fs.mkdtempSync(path.join(outside, 'crashed-'));",
        "fs.writeFileSync(path.join(location, 'input.txt'), 'crashed');",
        "const { dev, ino, birthtimeNs } = fs.lstatSync(location, { bigint: true });",
        "TestRunRoot.recordAllocation({ location, dev, ino, birthtimeNs });",
      ].join("\n"),
    );
    assert.equal(path.dirname(ordinary.root), parent);
    assert.equal(ordinary.tmpdir, ordinary.root);
    assert.equal(fs.existsSync(ordinary.root), false);
    assert.equal(fs.existsSync(dead), false, "an exited owner's root is swept");
    assert.equal(fs.statSync(killed.root).isDirectory(), true);
    assert.deepEqual(
      survivors(),
      abandoned,
      "a run removes its own fixtures and no live run's",
    );
    assert.equal(
      fs.readFileSync(path.join(unowned, "input.txt"), "utf8"),
      "unowned",
    );
    assert.equal(fs.statSync(foreign).isDirectory(), true);

    const replaced = abandoned.find((name) => name.startsWith("replaced-"))!;
    fs.renameSync(path.join(outside, replaced), path.join(parent, "original"));
    fs.mkdirSync(path.join(outside, replaced));
    fs.writeFileSync(owner, String(exited.pid));
    const retaining = bind(
      [
        "const kept = fs.mkdtempSync(path.join(root, 'kept-'));",
        "TestRunRoot.recordRetention(fs.realpathSync.native(kept), 'a reader may remain');",
        "TestProject.retainTemporaryDirectory(TestProject.tmpdir('retained-', outside), 'a reader may remain outside');",
      ].join("\n"),
    );
    assert.equal(fs.existsSync(killed.root), false);
    assert.match(
      fs.readFileSync(path.join(retaining.root, "retained.log"), "utf8"),
      /\ta reader may remain\n.*\ta reader may remain outside\n$/,
    );
    const retained = survivors();
    assert.equal(retained.length, 2, retained.join(", "));
    assert.equal(retained[0], replaced, "a replaced directory stays");
    assert.match(retained[1]!, /^retained-/);

    const later = bind("");
    assert.equal(
      fs.existsSync(retaining.root),
      false,
      "a later run reclaims the retained root of an exited owner",
    );
    assert.deepEqual(survivors(), [replaced]);
    assert.equal(fs.existsSync(later.root), false);

    const owned = fs.mkdtempSync(path.join(parent, "ttsc-run-owner-"));
    const inherited = bind("", { env: { [TestRunRoot.ENV]: owned } });
    assert.equal(inherited.root, owned);
    assert.equal(fs.statSync(owned).isDirectory(), true);
    assert.deepEqual(
      fs
        .readdirSync(parent)
        .filter((name) => name.startsWith("ttsc-run-"))
        .sort(),
      [path.basename(owned), "ttsc-run-unowned"].sort(),
    );
  } finally {
    live.kill();
    if (live.exitCode === null && live.signalCode === null)
      await new Promise((resolve) => live.once("exit", resolve));
  }
}
