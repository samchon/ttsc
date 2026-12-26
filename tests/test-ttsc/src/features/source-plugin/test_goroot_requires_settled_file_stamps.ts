import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { hashPluginBuildEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/hashPluginBuildEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies a mutable SDK cannot reuse bytes from an open clock tick (#3337).
 *
 * 1. Supply successive equal-length payloads under the same native metadata.
 * 2. Compare the aggregate and validate both witnesses against the latest file.
 * 3. Move the SDK population during a settled read, then restore it.
 * 4. Require settled reuse across stores and byte checks without a clock.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls hashPluginBuildEnvironment with an explicit SDK and counts its byte requests. Validates the resulting environment witnesses against the filesystem.
 * @evidence contracts/testing.md#independent-expectations Two authored files differ by one byte. Returning the earlier bytes for the first read models a coarse clock without requiring a timed rewrite. Only the current bytes can validate.
 * @evidence contracts/testing.md#distinguishing-cases Equal change stamp, absent device and absent store cannot justify metadata reuse. A temporary sibling prevents publication. A fresh store with a later reference can reuse a stable aggregate.
 * @evidence contracts/testing.md#execution-ownership The discovered unit uses one temporary SDK, the public byte adapter and real cache directories. No Go command runs.
 */
export function test_goroot_requires_settled_file_stamps(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-sdk-tick-"));
  const sdk = path.join(root, "sdk");
  const file = path.join(sdk, "src", "unit.go");
  const sibling = path.join(sdk, "src", "sibling.go");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "package a\n");
  const earlier = fs.readFileSync(file);
  fs.writeFileSync(file, "package b\n");
  const stat = fs.statSync(file, { bigint: true });
  nextFilesystemTick(root);
  const open = (name: string) => {
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, name),
      env: {},
    });
    assert.ok(store);
    return store;
  };
  const store = open("cache");
  const tick = {
    ...store,
    references: new Map([[stat.dev, stat.ctimeNs]]),
  };
  const read = (
    identities: PluginContentIdentities.Store | undefined,
    payload: (name: string) => Buffer = fs.readFileSync,
  ) => {
    let reads = 0;
    const witness = new Map<string, string>();
    const hash = crypto.createHash("sha256");
    hashPluginBuildEnvironment(
      hash,
      undefined,
      root,
      { GOROOT: sdk },
      {
        readFile(name) {
          ++reads;
          return payload(name);
        },
      },
      witness,
      identities,
    );
    return { digest: hash.digest("hex"), reads, witness };
  };
  for (const [label, identities] of [
    ["open tick", tick],
    ["missing device", { ...store, references: new Map() }],
    ["missing store", undefined],
  ] as const) {
    const first = read(identities, () => earlier);
    const next = read(identities);
    assert.notEqual(
      next.digest,
      first.digest,
      `${label} reused stale SDK bytes`,
    );
    assert.equal(next.reads, 1);
    assert.equal(PluginBuildEnvironmentWitness.holds(first.witness), false);
    assert.equal(PluginBuildEnvironmentWitness.holds(next.witness), true);
    PluginBuildEnvironmentWitness.promoteExecutables(
      first.witness,
      () => store.references,
    );
    assert.equal(PluginBuildEnvironmentWitness.holds(first.witness), false);
  }
  const changing = read(store, (name) => {
    fs.writeFileSync(sibling, "package c\n");
    return fs.readFileSync(name);
  });
  assert.equal(changing.reads, 1);
  fs.unlinkSync(sibling);
  const stable = read(store);
  assert.equal(stable.reads, 1, "published a moving SDK");
  const warm = read(open("other-cache"));
  assert.equal(warm.reads, 0);
  assert.equal(warm.digest, stable.digest);
  assert.equal(read(tick).reads, 1, "an open tick borrowed a settled memo");
}
