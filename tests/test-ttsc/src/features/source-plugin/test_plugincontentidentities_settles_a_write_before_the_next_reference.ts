import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a writer can wait until its own write is separable from the next
 * clock reference, and that the wait is bounded.
 *
 * A proof refuses an input whose stamps share its reference's tick. `ttsx`
 * writes the kept config a build reads at once, so on a coarse metadata clock,
 * such as Windows' fifteen-millisecond tick, that build could never be stored
 * or adopted until the writer waits for the tick to end.
 *
 * 1. A file written just now settles, and a reference minted afterwards separates
 *    both of its stamps.
 * 2. A file stamped in the future never separates; the wait gives up within its
 *    bound.
 * 3. A missing file does not settle.
 * 4. A probe directory that is a file mints no reference; the wait gives up at
 *    once rather than waiting out its bound.
 *
 * Each case leaves no probe in the directory it minted in.
 *
 * @evidence contracts/testing.md#behavioral-verification PluginContentIdentities.settle runs against real files and real probes; the result is compared with the predicate every bracketed proof applies, `separable` over a reference minted after the call.
 * @evidence contracts/testing.md#independent-expectations A future modification stamp cannot precede any reference by construction, and a missing file has no stamps; the elapsed bound is far above the given limit and far below a hang.
 * @evidence contracts/testing.md#distinguishing-cases A settled write, a write that cannot settle, an absent file and a refused probe give true, false within the bound, false and false, and only the first is separable afterwards. The refused probe is given ten minutes and must return within two, which only a hang exceeds.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary directory and reads its listing after every call.
 */
export function test_plugincontentidentities_settles_a_write_before_the_next_reference(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-settle-write-"),
  );
  const probes = (): string[] =>
    fs.readdirSync(root).filter((name) => name.endsWith(".probe"));
  const separated = (file: string): boolean =>
    PluginContentIdentities.separable(
      PluginContentIdentities.mintReference(root),
      fs.lstatSync(file, { bigint: true }),
      true,
    );

  // 1. A fresh write settles.
  const written = path.join(root, "written.json");
  fs.writeFileSync(written, "{}");
  assert.equal(
    PluginContentIdentities.settle(written, root),
    true,
    "a fresh write settles",
  );
  assert.equal(separated(written), true, "a later reference separates it");
  assert.deepEqual(probes(), [], "the settling leaves no probe");

  // 2. A future stamp never separates, and the wait is bounded.
  const future = path.join(root, "future.json");
  fs.writeFileSync(future, "{}");
  const ahead = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  fs.utimesSync(future, ahead, ahead);
  const started = performance.now();
  assert.equal(
    PluginContentIdentities.settle(future, root, 50),
    false,
    "a future stamp does not settle",
  );
  assert.ok(
    performance.now() - started < 120_000,
    "the wait gives up within its bound",
  );
  assert.equal(separated(future), false, "nothing separates it");
  assert.deepEqual(probes(), [], "the bounded wait leaves no probe");

  // 3. A missing file does not settle.
  assert.equal(
    PluginContentIdentities.settle(path.join(root, "missing.json"), root),
    false,
    "a missing file does not settle",
  );
  assert.deepEqual(probes(), [], "a missing file leaves no probe");

  // 4. A directory that refuses the probe gives up at once.
  const refused = performance.now();
  assert.equal(
    PluginContentIdentities.settle(written, written, 600_000),
    false,
    "no probe, no settling",
  );
  assert.ok(
    performance.now() - refused < 120_000,
    "a refused probe does not wait out its bound",
  );
}
