import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  computeProjectFingerprint,
  createSnapshotRecorder,
  prepareSnapshot,
  resolveProjectView,
} from "../../../../../packages/metro/src/core/fingerprint";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the static key reads no source at all, and that the full key's
 * overlapping roots share reads without hiding edits.
 *
 * Metro computes its static key at every start. Only names, native identities
 * and config text enter it, so reading the project's sources and the recorded
 * inputs made an unchanged start pay for their size.
 *
 * 1. Record an input outside the project, compute the static key and require no
 *    read. Require the same key after both files change.
 * 2. Require one project map per observation, and one read of each config,
 *    including the one both projects extend. Require the same key while the
 *    disk holds other configs than that read. Add a member, a nested project
 *    and an edit of its config between the two observations and require a
 *    nonce, then compare each settled state and its restoration.
 * 3. In the full key, count two reads of a source reached through two roots and of
 *    the recorded input. Change the source between observations and require a
 *    nonce, then compare its settled content and a new member.
 *
 * @evidence contracts/testing.md#behavioral-verification The real fingerprint runs over a real project through operations that count each read and listing and delegate to the native filesystem.
 * @evidence contracts/testing.md#independent-expectations The static key holds names and config text, so zero reads is its cost whatever the sources hold. The full key compares two observations, which read each distinct file once.
 * @evidence contracts/testing.md#distinguishing-cases Separates source and recorded-input edits, a member and an edit that land between the observations, a settled new member and its removal, in both key modes.
 * @evidence contracts/testing.md#execution-ownership TestProject owns the project; no transformer, worker or Metro host runs.
 */
export function test_cache_key_reads_each_source_once_per_observation(): void {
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
    "recorded.d.ts": "declare const recorded: 1;",
  });
  const source = path.join(projectRoot, "src", "a.ts");
  const added = path.join(projectRoot, "src", "added.ts");
  const recorded = path.join(workspace, "recorded.d.ts");
  prepareSnapshot(projectRoot);
  createSnapshotRecorder().record({
    input: recorded,
    project: resolveProjectView({ projectRoot }),
  });
  prepareSnapshot(projectRoot);

  const reads = new Map<string, number>();
  const configs = new Map<string, number>();
  const served = new Map<string, string>();
  let listings = 0;
  let maps = 0;
  const key = (
    staticKey: boolean,
    hooks: {
      listing?: (count: number) => void;
      map?: (count: number) => void;
      read?: (count: number) => void;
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
      staticKey,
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
          const bytes = fs.readFileSync(file);
          const count = (reads.get(file) ?? 0) + 1;
          reads.set(file, count);
          if (file === source) hooks.read?.(count);
          return bytes;
        },
      },
    });
  };
  const digest = /^[a-f0-9]{64}$/;

  // 1. The static key.
  const initial = key(true);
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
  assert.equal(key(true), initial, "every config fact comes from that read");
  for (const [name, text] of served) {
    fs.writeFileSync(path.join(workspace, name), text);
  }
  served.clear();
  fs.writeFileSync(source, "export const a=2;");
  fs.writeFileSync(recorded, "declare const recorded: 2;");
  assert.equal(key(true), initial, "no content enters it");

  // 2. The listing that starts the second observation adds a member first.
  assert.match(
    key(true, {
      listing: (count) => {
        if (count === observation + 1) fs.writeFileSync(added, "export {};");
      },
    }),
    /^nonce:/,
    "the two observations must agree on the membership",
  );
  const expanded = key(true);
  assert.match(expanded, digest);
  assert.notEqual(expanded, initial);
  fs.unlinkSync(added);
  assert.equal(key(true), initial);

  // A project appears, then its config changes, between the two maps.
  const nested = path.join(projectRoot, "src", "tsconfig.json");
  for (const text of ['{"include":["."]}', '{"include":["*"]}']) {
    assert.match(
      key(true, {
        map: (count) => {
          if (count === 2) fs.writeFileSync(nested, text);
        },
      }),
      /^nonce:/,
      "the two observations must agree on the projects",
    );
    assert.notEqual(key(true), initial);
  }
  fs.unlinkSync(nested);
  assert.equal(key(true), initial);

  // 3. The full key.
  const complete = key(false);
  assert.match(complete, digest);
  assert.equal(reads.get(source), 2, "one read per observation");
  assert.equal(reads.get(recorded), 2);
  assert.match(
    key(false, {
      read: (count) => {
        if (count === 1) fs.writeFileSync(source, "export const a=3;");
      },
    }),
    /^nonce:/,
  );
  const edited = key(false);
  assert.match(edited, digest);
  assert.notEqual(edited, complete);
  fs.writeFileSync(added, "export {};");
  const grown = key(false);
  assert.match(grown, digest);
  assert.notEqual(grown, edited);
}
