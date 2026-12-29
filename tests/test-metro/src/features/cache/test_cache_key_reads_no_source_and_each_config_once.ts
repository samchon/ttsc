import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  computeProjectFingerprint,
  prepareSnapshot,
} from "../../../../../packages/metro/src/core/fingerprint";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the static key reads no source at all, and each config once per
 * observation.
 *
 * Metro computes its static key at every start. Only names, native identities
 * and config text enter it, so reading the project's sources made an unchanged
 * start pay for their size.
 *
 * 1. Compute the key and require no read. Require the same key after a source
 *    changed.
 * 2. Require one project map per observation, and one read of each config,
 *    including the one both projects extend. Require the same key while the
 *    disk holds other configs than that read.
 * 3. Add a member, a nested project and an edit of its config between the two
 *    observations and require a nonce, then compare each settled state and its
 *    restoration.
 *
 * @evidence contracts/testing.md#behavioral-verification The real fingerprint runs over a real project through operations that count each read and listing and delegate to the native filesystem.
 * @evidence contracts/testing.md#independent-expectations The key holds names and config text, so zero reads is its cost whatever the sources hold.
 * @evidence contracts/testing.md#distinguishing-cases Separates a source edit, a member and a config edit that land between the observations, a settled new member and its removal.
 * @evidence contracts/testing.md#execution-ownership TestProject owns the project; no transformer, worker or Metro host runs.
 */
export function test_cache_key_reads_no_source_and_each_config_once(): void {
  const workspace = fs.realpathSync.native(
    TestProject.tmpdir("metro-key-reads-"),
  );
  const projectRoot = path.join(workspace, "app");
  TestProject.writeFiles(workspace, {
    "base.json": '{"compilerOptions":{"composite":true}}',
    "app/tsconfig.json":
      '{"extends":"../base.json","include":["src"],"references":[{"path":"../ui"}]}',
    "ui/tsconfig.json":
      '{"extends":"../base.json","include":["src","../app/src"]}',
    "ui/src/button.ts": "export const b=1;",
    "app/src/a.ts": "export const a=1;",
  });
  const source = path.join(projectRoot, "src", "a.ts");
  const added = path.join(projectRoot, "src", "added.ts");
  prepareSnapshot(projectRoot);

  const reads = new Map<string, number>();
  const configs = new Map<string, number>();
  const served = new Map<string, string>();
  let listings = 0;
  let maps = 0;
  const key = (
    hooks: {
      listing?: (count: number) => void;
      map?: (count: number) => void;
    } = {},
  ) => {
    reads.clear();
    configs.clear();
    listings = 0;
    maps = 0;
    return computeProjectFingerprint({
      projectRoot,
      readConfigText(file) {
        const name = path.relative(workspace, file).replaceAll("\\", "/");
        configs.set(name, (configs.get(name) ?? 0) + 1);
        return served.get(name) ?? fs.readFileSync(file, "utf8");
      },
      projectDiscoveryFilesystem: {
        readdir(directory) {
          if (directory === projectRoot) {
            maps += 1;
            hooks.map?.(maps);
          }
          return fs.readdirSync(directory, { withFileTypes: true });
        },
        realpath: fs.realpathSync.native,
        stat: fs.statSync,
      },
      inputFilesystem: {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        readdir(directory) {
          if (directory === projectRoot) {
            listings += 1;
            hooks.listing?.(listings);
          }
          return DEFAULT_FILESYSTEM_OPERATIONS.readdir(directory);
        },
        readFile(file) {
          reads.set(file, (reads.get(file) ?? 0) + 1);
          return fs.readFileSync(file);
        },
      },
    });
  };
  const digest = /^[a-f0-9]{64}$/;

  const initial = key();
  assert.match(initial, digest);
  assert.deepEqual(
    [...reads],
    [],
    "the static key reads no file it only names",
  );
  const observation = listings / 2;
  assert.ok(Number.isInteger(observation) && observation > 0);
  assert.equal(maps, 2, "each observation maps the projects once");
  assert.deepEqual(
    [...configs].sort(),
    [
      ["app/tsconfig.json", 2],
      ["base.json", 2],
      ["ui/tsconfig.json", 2],
    ],
    "each observation reads a config once",
  );

  // A reader that went past the observation's reading would meet these texts.
  for (const name of configs.keys()) {
    const file = path.join(workspace, name);
    served.set(name, fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, '{"include":["none"]}');
  }
  assert.equal(key(), initial, "every config fact comes from that read");
  for (const [name, text] of served) {
    fs.writeFileSync(path.join(workspace, name), text);
  }
  served.clear();
  fs.writeFileSync(source, "export const a=2;");
  assert.equal(key(), initial, "no content enters it");

  // The listing that starts the second observation adds a member first.
  assert.match(
    key({
      listing: (count) => {
        if (count === observation + 1) fs.writeFileSync(added, "export {};");
      },
    }),
    /^nonce:/,
    "the two observations must agree on the membership",
  );
  const expanded = key();
  assert.match(expanded, digest);
  assert.notEqual(expanded, initial);
  fs.unlinkSync(added);
  assert.equal(key(), initial);

  // A project appears, then its config changes, between the two maps.
  const nested = path.join(projectRoot, "src", "tsconfig.json");
  const ledger = new TestFailureLedger();
  for (const text of ['{"include":["."]}', '{"include":["*"]}']) {
    ledger.row(`nested config mid-observation ${text}`, () => {
      assert.match(
        key({
          map: (count) => {
            if (count === 2) fs.writeFileSync(nested, text);
          },
        }),
        /^nonce:/,
        "the two observations must agree on the projects",
      );
      assert.notEqual(key(), initial);
    });
  }
  fs.rmSync(nested, { force: true });
  ledger.row("restores initial key after nested config removal", () => {
    assert.equal(key(), initial);
  });
  ledger.throwIfFailed("cache key nested-project observations");
}
