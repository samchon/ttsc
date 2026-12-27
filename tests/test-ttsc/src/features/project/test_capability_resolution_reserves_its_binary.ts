import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { prunePluginCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/prunePluginCacheRoot";
import { CapabilityProject } from "../../internal/CapabilityProject";

/**
 * Verifies that a resolver taking over a recorded answer protects its
 * executable from collection and refuses unsafe publications.
 *
 * 1. Retire the old reader, take two hits and collect with a zero budget.
 * 2. Remove the executable, rebuild, then put a directory in its place.
 * 3. Redirect the key to an unrelated directory containing a matching name.
 *
 * @evidence contracts/testing.md#behavioral-verification Production capability reads and forced collection contend for the same binary cache entry. The resolver also exercises fallback builds.
 * @evidence contracts/testing.md#independent-expectations Only the selected entry has a live consumer. The unrelated entry must be collectible and the redirected target must receive no reservation.
 * @evidence contracts/testing.md#distinguishing-cases Fresh and repeated hits, missing and nonordinary binaries, and a redirected key distinguish selection, rebuild and refusal.
 * @evidence contracts/testing.md#execution-ownership This private filesystem unit answers the compiler and descriptor commands in process. Dropping the old reservation models a prior reader that has exited.
 */
export function test_capability_resolution_reserves_its_binary(): void {
  const project = new CapabilityProject();
  const initial = project.resolve();
  const binary = initial.binary;
  assert.ok(binary);
  const key = path.dirname(binary);
  const root = path.dirname(key);
  const readers = path.join(key, ".binary-users");
  fs.rmSync(readers, { recursive: true });
  const hit = project.resolve();
  assert.equal(hit.loads, 0);
  assert.equal(hit.binary, binary);
  assert.equal(project.resolve().loads, 0);
  const other = path.join(root, "unselected");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, path.basename(binary)), "unused");
  prunePluginCacheRoot(root, {
    force: true,
    maxBytes: 0,
    now: Date.now() + 1000,
    protectedAgeMs: 0,
    targetBytes: 0,
  });
  assert.equal(fs.existsSync(other), false);
  assert.ok(fs.existsSync(binary), "collected a selected binary");
  assert.equal(fs.readdirSync(readers).length, 1);
  assert.equal(hit.current(), true);

  fs.unlinkSync(binary);
  assert.equal(hit.current(), false);
  const rebuilt = project.resolve();
  assert.equal(rebuilt.loads, 1);
  assert.equal(rebuilt.binary, binary);
  assert.equal(rebuilt.current(), true);
  fs.unlinkSync(binary);
  fs.mkdirSync(binary);
  assert.equal(rebuilt.current(), false);
  assert.equal(project.resolve().status, "unavailable");

  const foreign = path.join(project.root, "foreign");
  fs.mkdirSync(foreign);
  const name = path.basename(binary);
  fs.writeFileSync(path.join(foreign, name), "foreign");
  fs.renameSync(key, path.join(project.root, "original"));
  project.link(foreign, key);
  assert.equal(rebuilt.current(), false);
  assert.equal(project.resolve().status, "unavailable");
  assert.deepEqual(fs.readdirSync(foreign), [name]);
}
