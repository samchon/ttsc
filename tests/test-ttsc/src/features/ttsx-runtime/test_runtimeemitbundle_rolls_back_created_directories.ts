import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { RuntimeIncrementalState } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeIncrementalState";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a rejected delivery leaves its directory names available (#3265).
 *
 * 1. Damage the last body below a directory the run already owns.
 * 2. Refuse the bundle, its extraction and its incremental seed.
 * 3. Refuse a parked seed with a link inside newly created directories.
 * 4. Reuse the directory name as a file after rollback and repeat cleanup.
 *
 * @evidence contracts/testing.md#behavioral-verification The real bundle and seed owners populate a temporary run. Native directory listings and exclusive writes check the surviving paths.
 * @evidence contracts/testing.md#independent-expectations The run owns an empty directory and one holding a private file. A later writer must be free to claim the nested name.
 * @evidence contracts/testing.md#distinguishing-cases The damaged last body follows two siblings and build information. The parked tree fails inside the new hierarchy. A second rollback must preserve an intervening write.
 * @evidence contracts/testing.md#execution-ownership TestProject owns the temporary tree. No compiler, process or native watcher starts.
 */
export function test_runtimeemitbundle_rolls_back_created_directories(): void {
  const root = TestProject.tmpdir("delivery-");
  const run = path.join(root, "run");
  const parent = path.join(run, "prior");
  const kept = path.join(parent, "kept");
  const nested = path.join("prior", "new", "deep");
  const claim = path.join(parent, "new");
  fs.mkdirSync(parent, { recursive: true });
  fs.mkdirSync(path.join(run, "empty"));
  fs.writeFileSync(kept, "prior");
  const clean = (reason: string) => {
    assert.deepEqual(fs.readdirSync(run).sort(), ["empty", "prior"], reason);
    assert.deepEqual(fs.readdirSync(path.join(run, "empty")), [], reason);
    assert.deepEqual(fs.readdirSync(parent), ["kept"], reason);
    assert.equal(fs.readFileSync(kept, "utf8"), "prior");
  };

  const file = path.join(root, "outputs");
  const info = RuntimeIncrementalState.BUILD_INFO_FILENAME;
  RuntimeEmitBundle.archive(
    file,
    [
      [info, Buffer.from("{}")],
      [path.join("empty", "c.js"), Buffer.from("c")],
      [path.join(nested, "a.js"), Buffer.from("a")],
      [path.join(nested, "b.js"), Buffer.from("b")],
      ["last.js", Buffer.from("last")],
    ],
    "record",
  );
  const bytes = fs.readFileSync(file);
  fs.writeFileSync(file, Buffer.concat([bytes.subarray(0, -1), Buffer.of(0)]));
  const inspected = RuntimeEmitBundle.inspect(file);
  assert.throws(
    () => RuntimeEmitBundle.restore(file, run, inspected),
    /invalid runtime output bundle body/,
  );
  clean("rejected bundle left output directories");
  const written = [kept];
  const relativeNames = ["prior"];
  assert.throws(
    () =>
      RuntimeEmitBundle.extract(file, run, written, inspected, {
        required: info,
        relativeNames,
      }),
    /invalid runtime output bundle body/,
  );
  assert.deepEqual(written, [kept]);
  assert.deepEqual(relativeNames, ["prior"]);
  clean("partial extraction survived");

  const seed = {
    sourceEmitDir: run,
    targetEmitDir: run,
    relocatedEmittedSources: {},
  };
  assert.equal(
    RuntimeIncrementalState.seedEmitDir({
      ...seed,
      fromBundle: { file, annex: "record" },
    }),
    undefined,
  );
  clean("partial seed survived");
  const parked = path.join(root, "parked");
  fs.mkdirSync(path.join(parked, nested), { recursive: true });
  fs.writeFileSync(path.join(parked, info), "{}");
  fs.symlinkSync(parent, path.join(parked, nested, "link"), "junction");
  assert.equal(
    RuntimeIncrementalState.seedEmitDir({ ...seed, fromDirectory: parked }),
    undefined,
  );
  clean("parked directory survived");

  fs.writeFileSync(file, bytes);
  const delivery = RuntimeEmitBundle.extract(file, run, written);
  assert.equal(fs.readFileSync(path.join(run, nested, "a.js"), "utf8"), "a");
  delivery.rollback();
  clean("withdrawn seed survived");
  fs.writeFileSync(claim, "fresh", { flag: "wx" });
  written.push(claim);
  delivery.rollback();
  assert.throws(() => RuntimeEmitBundle.extract(file, run, written));
  assert.deepEqual(written, [kept, claim]);
  assert.equal(fs.existsSync(path.join(run, info)), false);
  assert.equal(fs.readFileSync(claim, "utf8"), "fresh");
}
