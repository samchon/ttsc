import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { AuthoredRuntimeStore } from "../../internal/AuthoredRuntimeStore";

/**
 * Verifies a publication in a system store leaves the parked build there until
 * an adoption takes it.
 *
 * A publication writes a bundle and a record, and either can fail. A parked
 * build that was removed for a publication without a record is a build lost.
 *
 * 1. Park a build, and block the address of the record.
 * 2. Publish after the input moved, first without a record, then whole. Require
 *    the parked build after both.
 * 3. Copy the parked build, and adopt: one of the two leaves the store.
 *
 * @evidence contracts/testing.md#behavioral-verification The production cache parks, publishes and adopts real folders, and the store is looked at after each request.
 * @evidence contracts/testing.md#independent-expectations Each script holds the number of its build. The two files of a publication lie beside the folder of the parked builds.
 * @evidence contracts/testing.md#distinguishing-cases A publication with only its bundle, a whole one and an adoption follow each other over one parked build.
 * @evidence contracts/testing.md#execution-ownership A unit over one private store. No process starts.
 */
export function test_a_publication_leaves_the_parked_build_of_its_store(): void {
  const store = new AuthoredRuntimeStore();
  const { emitDir } = store.request();
  const { parked } = store.saved(emitDir).plan;
  store.park();
  assert.equal(store.parkedText(parked), "build 1");

  const pending = path.dirname(parked);
  const record = pending.replace(/\.pending$/, ".json");
  const bundle = pending.replace(/\.pending$/, ".bundle");
  fs.mkdirSync(record);
  for (const whole of [false, true]) {
    const inline = store.worker();
    store.request({
      emitDir: inline,
      delivery: "publish",
      replay: (original) => (original === inline ? undefined : "input changed"),
    });
    assert.ok(fs.lstatSync(bundle).isFile());
    assert.equal(fs.lstatSync(record).isFile(), whole);
    assert.equal(store.parkedText(parked), "build 1");
    if (!whole) fs.rmdirSync(record);
  }

  const copy = path.join(pending, `1-1-${crypto.randomUUID()}`);
  fs.cpSync(parked, copy, { recursive: true });
  const { builds } = store;
  assert.equal(store.request({ delivery: "adopt" }).text, "build 1");
  assert.equal(store.builds, builds);
  assert.equal(fs.existsSync(parked), false);
  assert.equal(store.parkedText(copy), "build 1");
}
