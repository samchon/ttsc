import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { WitnessedLoadAnswers } from "../../../../../packages/ttsc/src/plugin/internal/source/WitnessedLoadAnswers";
import { hashPluginBuildEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/hashPluginBuildEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies an SDK addition cannot hide behind a directory stamp (#3371).
 *
 * 1. Capture an empty source folder while the probe shares its tick.
 * 2. Add a file and model equal directory metadata across the edit.
 * 3. Repeat without a listing probe and without a device reference.
 * 4. Check promotion on disk and a change of kind under an unchanged name.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual SDK walk, witness validator and answer store. Only the captured directory's ordinary metadata is aligned to model a coarse clock.
 * @evidence contracts/testing.md#independent-expectations The new source belongs to the SDK and changes its digest. The prior empty directory could not have covered the new bytes.
 * @evidence contracts/testing.md#distinguishing-cases Compares a shared tick, absent device, unproved listing clock, stable replay and promotion. The neighboring file test covers edits to selected bytes.
 * @evidence contracts/testing.md#execution-ownership This discovered unit owns a temporary SDK and cache and supplies GOROOT directly. No Go command runs.
 */
export function test_goroot_requires_settled_directory_stamps(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-sdk-dir-"));
  const sdk = path.join(root, "sdk");
  const source = path.join(sdk, "src");
  const file = path.join(source, "unit.go");
  fs.mkdirSync(source, { recursive: true });
  const open = () => {
    nextFilesystemTick(root);
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, "cache"),
      env: {},
    });
    assert.ok(store);
    const { dev } = fs.statSync(source, { bigint: true });
    return { ...store, listings: new Set([dev]) };
  };
  const read = (store?: PluginContentIdentities.Store) => {
    const witness = new Map<string, string>();
    const hash = crypto.createHash("sha256");
    hashPluginBuildEnvironment(
      hash,
      undefined,
      root,
      { GOROOT: sdk },
      { readFile: fs.readFileSync },
      witness,
      store,
    );
    return { value: hash.digest("hex"), witness };
  };
  const stamp = (directory: string) => {
    const ordinary = new Map<string, string>();
    PluginBuildEnvironmentWitness.add(ordinary, directory);
    return ordinary.get(directory)!;
  };
  const align = (
    witness: Map<string, string>,
    directory: string,
    before: string,
  ): void => {
    const current = stamp(directory);
    let found = false;
    for (const [key, captured] of witness)
      if (PluginBuildEnvironmentWitness.pathOf(key)?.file === directory) {
        assert.ok(captured.startsWith(before));
        witness.set(key, current + captured.slice(before.length));
        found = true;
      }
    assert.ok(found);
  };
  const store = open();
  const { dev, ctimeNs } = fs.statSync(source, { bigint: true });
  const tick = { ...store, references: new Map([[dev, ctimeNs]]) };
  const oldStamp = stamp(source);
  const prior = [
    read(tick),
    read({ ...store, listings: new Set<bigint>() }),
    read({ ...store, references: new Map<bigint, bigint>() }),
    read(),
  ];
  for (const { witness } of prior)
    assert.ok(PluginBuildEnvironmentWitness.holds(witness));
  fs.writeFileSync(file, "package unit\n");
  const current = stamp(source);
  const fresh = read().value;
  for (const { value, witness } of prior) {
    assert.notEqual(value, fresh);
    align(witness, source, oldStamp);
    assert.equal(
      PluginBuildEnvironmentWitness.holds(witness),
      false,
      "a new SDK source escaped the environment witness",
    );
  }

  const settled = open();
  const unproved = { ...settled, listings: new Set<bigint>() };
  const pending = read(unproved);
  const key = "sdk-listing";
  WitnessedLoadAnswers.write(
    unproved,
    key,
    sdk,
    pending.value,
    pending.witness,
  );
  const replay = (owner: PluginContentIdentities.Store) =>
    WitnessedLoadAnswers.read(
      owner,
      key,
      sdk,
      (value): value is string => typeof value === "string",
    );
  assert.equal(replay(unproved)?.value, fresh);
  assert.equal(replay(settled)?.witness.get(source), current);
  assert.equal(replay(unproved)?.witness.get(source), current);
  assert.equal(read(settled).witness.get(source), current);

  // At the SDK root a file named src is ignored. A folder named src
  // selects a whole subtree, even though the list of names is unchanged.
  fs.unlinkSync(file);
  fs.rmdirSync(source);
  fs.writeFileSync(source, "ignored");
  const before = stamp(sdk);
  const ignored = read();
  fs.unlinkSync(source);
  fs.mkdirSync(source);
  fs.writeFileSync(file, "package unit\n");
  align(ignored.witness, sdk, before);
  assert.notEqual(read().value, ignored.value);
  assert.equal(PluginBuildEnvironmentWitness.holds(ignored.witness), false);
}
