import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { systemTempOutsideProject } from "../../../../../packages/ttsc/src/internal/systemTempOutsideProject";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies where the clock references of the devices beside the cache are
 * minted.
 *
 * A stamp proves something only against the clock of its own device, and a
 * Windows profile can lie on another drive than the cache (samchon/ttsc#2802).
 *
 * 1. Mint from temporary directories on a covered device, on one that refuses, and
 *    twice on a new one, with a project whose own device is covered and one
 *    whose is not.
 * 2. List the directories a mint considers by itself. The environment of the unit
 *    worker names its own folder alone, so a second drive or `/tmp` never
 *    appears.
 * 3. Mint twice in the real temporary folder. One private directory serves both and
 *    holds no probe afterwards.
 *
 * @evidence contracts/testing.md#behavioral-verification The production mint writes and removes real probes, and its references and the directories it leaves are read.
 * @evidence contracts/testing.md#independent-expectations The device of each directory is authored, so the case knows which one needs a reference.
 * @evidence contracts/testing.md#distinguishing-cases A covered, a refused, a new and a repeated device, and a project on a covered and an uncovered one, separate where a probe is minted.
 * @evidence contracts/testing.md#execution-ownership The case owns its project; nothing starts. When a store asks for these references belongs to test_plugincontentidentities_reuses_a_digest_only_while_its_metadata_holds.
 */
export function test_each_device_without_a_reference_mints_one(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-clock-devices-"),
  );
  const device = fs.lstatSync(root, { bigint: true }).dev;
  const uid = process.getuid?.();
  const probes = `ttsc-clock-references${uid === undefined ? "" : `-${uid}`}`;
  const ledger = new TestFailureLedger();

  // 1. Device 1 has a reference, 2 holds a directory another user took, and the
  // machine's own is minted.
  for (const [name, projectDevice, expected] of [
    ["the cache root covers the project", 1n, ["second"]],
    ["only the installation covers the project", 4n, ["own", "second"]],
  ] as const)
    ledger.row(name, () => {
      const project = path.join(root, `project-${projectDevice}`);
      const own = path.join(project, "node_modules", ".cache", "ttsc", "temp");
      fs.mkdirSync(path.join(project, "node_modules"), { recursive: true });
      const devices = new Map([
        [path.join(project, "covered"), 1n],
        [path.join(project, "refused"), 2n],
        [path.join(project, "second"), device],
        [path.join(project, "same"), device],
      ]);
      const temporaries = [...devices.keys()].map((directory) => ({
        directory,
      }));
      for (const { directory } of temporaries) fs.mkdirSync(directory);
      fs.writeFileSync(path.join(project, "refused", probes), "");
      const minted = PluginContentIdentities.temporaryReference(
        project,
        new Map([[1n, 1n]]),
        temporaries,
        (directory) => devices.get(directory) ?? projectDevice,
      );
      assert.deepEqual([...minted.references.keys()], [device]);
      assert.deepEqual(
        [own, ...devices.keys()]
          .filter((parent) =>
            fs
              .statSync(path.join(parent, probes), { throwIfNoEntry: false })
              ?.isDirectory(),
          )
          .map((parent) => (parent === own ? "own" : path.basename(parent))),
        expected,
      );
      assert.equal(
        fs.existsSync(path.join(project, "node_modules", ".cache")),
        (expected as readonly string[]).includes("own"),
        "an installation nobody needs is left alone",
      );
    });

  // 2.
  ledger.row("the directories the environment names", () => {
    const considered: string[] = [];
    PluginContentIdentities.temporaryReference(
      root,
      new Map([[1n, 1n]]),
      undefined,
      (directory) => {
        considered.push(directory);
        return 1n;
      },
    );
    assert.deepEqual(considered, [TestProject.physicalPath(os.tmpdir()), root]);
    for (const [platform, expected] of [
      ["linux", [os.tmpdir()]],
      [
        "win32",
        [os.tmpdir(), path.join(os.homedir(), "AppData", "Local", "Temp")],
      ],
    ] as const)
      assert.deepEqual(
        systemTempOutsideProject.environmentTemporaries(platform),
        expected,
      );
  });

  // 3.
  ledger.row("one private directory", () => {
    const temporary = systemTempOutsideProject(root);
    const directory = path.join(temporary, probes);
    const mint = (): bigint => {
      const minted = PluginContentIdentities.temporaryReference(
        root,
        new Map(),
      );
      assert.equal(
        minted.references.has(fs.statSync(temporary, { bigint: true }).dev),
        true,
      );
      return fs.lstatSync(directory, { bigint: true }).ino;
    };
    assert.equal(mint(), mint(), "the directory is not recreated");
    const stats = fs.lstatSync(directory);
    assert.equal(stats.isDirectory(), true);
    if (uid !== undefined) assert.equal(stats.mode & 0o077, 0);
    assert.deepEqual(
      fs
        .readdirSync(directory)
        .filter((name) => name.startsWith(`clock-${process.pid}-`)),
      [],
      "a probe is removed at once",
    );
  });
  ledger.throwIfFailed("Clock references were minted wrongly");
}
