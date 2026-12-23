import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeIncrementalState } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeIncrementalState";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the check state a build leaves reaches the next check of the same
 * identity whole, and no other.
 *
 * A seeded check reports only what changed. State of another configuration, a
 * damaged file or paths read from the wrong directory would hide errors, and
 * output paths that moved without the outputs would leave files unwritten.
 *
 * 1. Persist a build info without its outputs and seed it in another directory:
 *    sources are named from there and outputs where they were written.
 * 2. Seed for another identity, a missing key, a damaged file and the directory
 *    the build info was written in: nothing.
 * 3. Open two check sessions at once: separate directories, and the next session
 *    of the identity starts with the persisted state.
 * 4. Publish under another key and read it as a candidate, and refuse a store that
 *    may not change.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store writes, reads and relocates real files, and the test reads the seeded documents.
 * @evidence contracts/testing.md#independent-expectations The relocated paths are resolved from the new directory and compared with the authored files; library names are bare by upstream's grammar.
 * @evidence contracts/testing.md#distinguishing-cases Same and other identities, a later candidate key, a damaged document, outputs that travel or stay, and concurrent sessions are separate.
 * @evidence contracts/testing.md#execution-ownership This source unit owns one temporary tree and starts no process.
 */
export function test_runtime_check_state_reaches_only_its_own_next_check(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-check-state-"),
  );
  const directory = path.join(root, "store");
  const from = path.join(root, "run-1", "emit");
  const to = path.join(root, "elsewhere", "run-2", "emit");
  fs.mkdirSync(from, { recursive: true });
  fs.mkdirSync(to, { recursive: true });
  const sourceBuildInfoFile = path.join(from, ".ttsc.tsbuildinfo");
  const text = JSON.stringify({
    version: "7.1.2",
    fileNames: ["lib.es5.d.ts", "../../src/a.ts"],
    fileInfos: ["v0", "v1"],
    options: { outDir: "./", rootDir: "../../src", strict: true },
  });
  fs.writeFileSync(sourceBuildInfoFile, text);

  // 1 and 2. The build info of a rejected emit.
  RuntimeIncrementalState.persistCheckBuildInfo({
    directory,
    key: "a",
    identity: "same",
    sourceBuildInfoFile,
    sourceDir: from,
  });
  const target = path.join(to, ".ttsc.tsbuildinfo");
  const seeds = (identity: string, ...candidateKeys: string[]): boolean => {
    fs.rmSync(target, { force: true });
    const seeded = RuntimeIncrementalState.seedCheckOnlyBuildInfo({
      directory,
      key: "a",
      candidateKeys,
      identity,
      targetDir: to,
    });
    assert.equal(fs.existsSync(target), seeded);
    return seeded;
  };
  assert.equal(seeds("other", "a"), false);
  assert.equal(seeds("same", "missing"), false);
  assert.equal(seeds("same", "missing", "a"), true);
  interface Info {
    fileNames: string[];
    options: { outDir: string; rootDir: string; strict: boolean };
  }
  const seeded = JSON.parse(fs.readFileSync(target, "utf8")) as Info;
  assert.equal(seeded.fileNames[0], "lib.es5.d.ts");
  assert.deepEqual(
    [seeded.fileNames[1]!, seeded.options.rootDir, seeded.options.outDir].map(
      (name) => path.resolve(to, name),
    ),
    [path.join(root, "src", "a.ts"), path.join(root, "src"), from],
  );
  assert.equal(seeded.options.strict, true);
  // In its own directory the state would claim the outputs that are gone.
  fs.rmSync(sourceBuildInfoFile);
  assert.equal(
    RuntimeIncrementalState.seedCheckOnlyBuildInfo({
      directory,
      key: "a",
      identity: "same",
      targetDir: path.join(from, "..", "emit"),
    }),
    false,
  );
  assert.equal(fs.existsSync(sourceBuildInfoFile), false);
  const carried = JSON.parse(
    RuntimeIncrementalState.relocateBuildInfo(text, from, to),
  ) as Info;
  assert.equal(carried.options.outDir, "./", "outputs that travel move along");
  assert.deepEqual(carried.fileNames, seeded.fileNames);
  assert.equal(
    RuntimeIncrementalState.relocateBuildInfo("damaged", from, to),
    "damaged",
    "upstream rejects it and checks everything",
  );
  // Every list and option that names a source moves; an absolute name stays.
  const absolute = path.join(root, "types").split(path.sep).join("/");
  const named = JSON.parse(
    RuntimeIncrementalState.relocateBuildInfo(
      JSON.stringify({
        packageJsons: ["../../package.json"],
        missingPackageJsons: ["../../src/package.json"],
        options: {
          baseUrl: "../..",
          pathsBasePath: "../..",
          typeRoots: ["../../types", absolute],
          rootDirs: ["../../src"],
          declarationDir: "./types",
        },
      }),
      from,
      to,
      { outputsTravel: false },
    ),
  ) as {
    packageJsons: string[];
    missingPackageJsons: string[];
    options: Record<string, string | string[]>;
  };
  const resolved = (value: string | string[]): string[] =>
    [value].flat().map((name) => path.resolve(to, name));
  assert.deepEqual(
    [
      named.packageJsons,
      named.missingPackageJsons,
      named.options.baseUrl!,
      named.options.pathsBasePath!,
      named.options.typeRoots!,
      named.options.rootDirs!,
      named.options.declarationDir!,
    ].map(resolved),
    [
      [path.join(root, "package.json")],
      [path.join(root, "src", "package.json")],
      [root],
      [root],
      [path.join(root, "types"), path.join(root, "types")],
      [path.join(root, "src")],
      [path.join(from, "types")],
    ],
  );
  assert.equal(named.options.typeRoots![1], absolute);

  const [stored] = fs.readdirSync(directory);
  fs.appendFileSync(path.join(directory, stored!), " ");
  assert.equal(seeds("same", "a"), false, "a damaged document seeds nothing");

  // 3. The state of a check host.
  const open = (identity: string) => {
    const session = RuntimeIncrementalState.prepareCheckSession({
      directory,
      key: "b",
      identity,
      projectRoot: root,
      runDir: root,
    })!;
    const file = path.join(session.dir, "lint-state.json");
    return {
      ...session,
      file,
      state: fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined,
    };
  };
  const first = open("same");
  const second = open("same");
  assert.notEqual(first.dir, second.dir);
  assert.equal(first.state, undefined);
  fs.writeFileSync(first.file, "linted");
  first.persist();
  first.cleanup();
  assert.equal(fs.existsSync(first.dir), false);
  assert.equal(fs.existsSync(second.dir), true);
  second.cleanup();
  const next = open("same");
  const other = open("other");
  assert.deepEqual([next.state, other.state], ["linted", undefined]);
  next.cleanup();
  other.cleanup();
  const [session] = fs
    .readdirSync(directory)
    .filter((name) => name.startsWith("b."));
  fs.appendFileSync(path.join(directory, session!), " ");
  const damaged = open("same");
  assert.equal(damaged.state, undefined, "a damaged session state is not read");
  damaged.cleanup();

  // Both documents of a check travel under the key they are published for, a
  // later request finds them among its candidates, and a store that may not
  // change is neither read nor written.
  const share = (
    keys: { key: string; candidateKeys?: string[] },
    allowed: boolean,
  ) =>
    RuntimeIncrementalState.prepareCheckSession({
      ...keys,
      directory,
      identity: "same",
      projectRoot: root,
      runDir: root,
      canChange: (location) => allowed || location !== directory,
    })!;
  const documents = (session: { dir: string }): string[] =>
    fs
      .readdirSync(session.dir)
      .sort()
      .map((name) => fs.readFileSync(path.join(session.dir, name), "utf8"));
  const refused = share({ key: "refused" }, false);
  fs.writeFileSync(path.join(refused.dir, "lint-state.json"), "lost");
  refused.persist();
  const producer = share({ key: "c" }, true);
  fs.writeFileSync(path.join(producer.dir, "check.tsbuildinfo"), "checked");
  fs.writeFileSync(path.join(producer.dir, "lint-state.json"), "linted");
  producer.persist("published");
  assert.deepEqual(
    fs.readdirSync(directory).filter((name) => /^(?:refused|c)\./.test(name)),
    [],
  );
  const candidates = { key: "d", candidateKeys: ["absent", "published"] };
  const reader = share(candidates, true);
  const unread = share(candidates, false);
  assert.deepEqual(
    [documents(reader), documents(unread)],
    [["checked", "linted"], []],
  );
  for (const session of [refused, producer, reader, unread]) session.cleanup();
}
