import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { HostInputMetadataSignatures } from "../../../../../packages/ttsc/src/plugin/internal/load/HostInputMetadataSignatures";

/**
 * Verifies absent siblings share the formatted ancestor metadata (#3185).
 *
 * 1. Ask for directory witnesses, then strict signatures of missing siblings.
 * 2. Reverse the order with a link to the directory and check both parts.
 * 3. Ask both questions of a regular file and start a fresh batch.
 *
 * @evidence contracts/testing.md#behavioral-verification A counting stat provider observes field reads through the production batch. Exact metadata strings are compared for every path.
 * @evidence contracts/testing.md#independent-expectations Files and links carry all six authored fields. Directory witnesses carry the first three. Relative tails name the requested sibling.
 * @evidence contracts/testing.md#distinguishing-cases Reformatting shared ancestors increases the counters. Sharing both directory modes loses timestamps or includes them in the witness. Carrying a prior batch hides a change.
 * @evidence contracts/testing.md#execution-ownership Only local metadata objects and the supplied filesystem operations are used.
 */
export function test_host_input_metadata_signatures_share_formatted_ancestors(): void {
  const root = path.resolve("inputs");
  let sizes = 0;
  let identities = 0;
  let version = 6n;
  const metadata = (dev: bigint, directory: boolean, link = false) => ({
    get dev() {
      ++identities;
      return dev;
    },
    ino: 2n,
    mode: 3n,
    get size() {
      ++sizes;
      return 4n;
    },
    mtimeNs: 5n,
    ctimeNs: version,
    isDirectory: () => directory,
    isSymbolicLink: () => link,
  });
  const open = (kind: "file" | "directory" | "link") =>
    HostInputMetadataSignatures.createBatch({
      lstatSync: ((file: string) => {
        if (file !== root) throw Object.assign(new Error(), { code: "ENOENT" });
        return metadata(1n, kind === "directory", kind === "link");
      }) as unknown as typeof fs.lstatSync,
      statSync: (() => metadata(7n, true)) as unknown as typeof fs.statSync,
    });

  const directory = open("directory");
  const names = Array.from({ length: 128 }, (_, i) => `missing${i}.json`);
  for (const name of names)
    assert.equal(
      directory.witness(path.join(root, name)),
      `${name}:1:2:3:1:2:3`,
    );
  assert.equal(sizes, 0);
  assert.equal(identities, 1, "reformatted directory witness");
  const all = "1:2:3:4:5:6";
  for (const name of names)
    assert.equal(
      directory.signature(path.join(root, name)),
      `${name}:${all}:${all}`,
    );
  assert.equal(sizes, 1);
  assert.equal(directory.witness(root), ":1:2:3:1:2:3");

  const link = open("link");
  for (const name of names) {
    const file = path.join(root, name);
    assert.equal(link.signature(file), `${name}:${all}:7:2:3:4:5:6`);
    assert.equal(link.witness(file), `${name}:${all}:7:2:3`);
  }
  assert.equal(sizes, 3, "reformatted link or target");

  const file = open("file");
  assert.equal(file.signature(root), `:${all}:${all}`);
  assert.equal(file.witness(root), `:${all}:${all}`);
  assert.equal(sizes, 4);
  version = 9n;
  assert.equal(open("file").signature(root), ":1:2:3:4:5:9:1:2:3:4:5:9");
  assert.equal(file.signature(root), `:${all}:${all}`);
}
