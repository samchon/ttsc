import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeOutputDelivery } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeOutputDelivery";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a delivery makes no folder outside its root, replaces nothing, and
 * takes nothing more once it was withdrawn.
 *
 * A withdrawn delivery has given its names back. A late write would leave a
 * file that no rollback knows.
 *
 * 1. Prepare a folder beside the root, and one whose name a file holds.
 * 2. Write over a file that was there before.
 * 3. Withdraw the delivery, then prepare and write again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production delivery works on real folders, which are listed after each refusal.
 * @evidence contracts/testing.md#independent-expectations What was there before is authored here and must be all that is left.
 * @evidence contracts/testing.md#distinguishing-cases Each refusal stands beside the same call that succeeds for a name the delivery may use.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder.
 */
export function test_runtime_output_delivery_refuses_what_it_does_not_own(): void {
  const parent = TestProject.physicalPath(TestProject.tmpdir("ttsc-delivery-"));
  const root = path.join(parent, "root");
  fs.mkdirSync(root);
  const prior = path.join(root, "prior");
  fs.writeFileSync(prior, "prior");
  const files = [prior];
  const delivery = new RuntimeOutputDelivery(root, files);
  const nested = path.join(root, "a", "b");

  assert.throws(
    () => delivery.prepare(path.join(parent, "beside")),
    /output outside delivery root/,
  );
  assert.throws(() => delivery.prepare(path.join(prior, "c")));
  delivery.prepare(nested);
  delivery.write(path.join(nested, "out.js"), "1");
  assert.throws(() => delivery.write(prior, "2"), { code: "EEXIST" });
  assert.deepEqual(files, [prior, path.join(nested, "out.js")]);

  delivery.rollback();
  assert.throws(() => delivery.prepare(nested), /already withdrawn/);
  assert.throws(
    () => delivery.write(path.join(root, "late.js"), "3"),
    /already withdrawn/,
  );
  assert.deepEqual(files, [prior]);
  assert.deepEqual(fs.readdirSync(parent), ["root"]);
  assert.deepEqual(fs.readdirSync(root), ["prior"]);
  assert.equal(fs.readFileSync(prior, "utf8"), "prior");
}
