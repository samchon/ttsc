import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { HostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/HostWatchBridge";
import type { TtscProjectRecord } from "../../../../../packages/unplugin/src/core/bridge/TtscProjectRecord";
import { fallbackToolDirectoryLocation } from "../../../../../packages/unplugin/src/core/bridge/fallbackToolDirectoryLocation";
import { writeProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { createRollupCachedModuleProof } from "../../../../../packages/unplugin/src/core/rollup/createRollupCachedModuleProof";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies Rollup's cache is answered from what a delivery carries in its
 * `meta`: a module is served only while it was compiled under the options the
 * build runs with and its project's record still holds the bytes its delivery
 * wrote (samchon/ttsc#1491), or, in a watching session, while the bridge owes
 * it no run (samchon/ttsc#2669).
 *
 * Rollup keys a cached module by its source alone, so a module whose types
 * changed, or that another `project`, overlay, or plugin list would compile
 * differently, was served as it was. A module nothing can prove runs again, and
 * one the adapter does not transform is not its to answer.
 *
 * 1. Without a watching session, ask about one delivery under equal and other
 *    options, about one that consulted no project, and about each delivery
 *    nothing proves.
 * 2. Move the record between two builds and inside one, and require each module to
 *    run until a delivery of its own hands the bytes now held.
 * 3. Require a run when a stale managed record cannot be changed.
 * 4. With a watching session, require the bridge's answer for the module's file
 *    and state, whatever the record holds, and no question where the options or
 *    the delivery already decide.
 *
 * @evidence contracts/testing.md#behavioral-verification createRollupCachedModuleProof runs over real record files, with the bridge's one question supplied.
 * @evidence contracts/testing.md#independent-expectations Node's SHA-256 over the record's bytes gives each digest, and each answer follows from which proof still holds.
 * @evidence contracts/testing.md#distinguishing-cases Equal and other options, no project, no, null, malformed and orphaned deliveries, another storage policy at the same path, a record moved between and inside builds, a read-only record, and a bridge that owes or does not. The read-only record needs an account that file permissions bind, so it is not asked as the POSIX superuser.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary records. No Rollup, watcher or compiler runs.
 */
export function test_rollup_cache_serves_a_delivery_only_under_its_options_and_record(): void {
  const root = TestProject.tmpdir("ttsc-unplugin-rollup-cache-proof-");
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(tsconfig, '{"files":[]}');
  /** Write a record whose project did not change, and tell its digest. */
  const write: Write = (file, signal, extra = {}) => {
    writeProjectRecordFile(file, {
      compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
      inputs: {},
      membership: null,
      root,
      signal,
      tsconfig,
      ...extra,
    });
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  };
  const file = path.join(root, "record.json");
  const digest = write(file, 0);

  assertRecords(root, file, digest, write);
  assertRefusedInvalidation(root, write);
  assertWatchingSession(file, digest, write);
}

const NAME = "ttsc-unplugin";

type Write = (
  file: string,
  signal: number,
  extra?: Pick<TtscProjectRecord, "privateStorage" | "recoveryTree">,
) => string;

/** A proof under options the case can switch, and its question. */
function createProof(bridge?: () => Pick<HostWatchBridge, "owes"> | undefined) {
  const state = { options: "A" };
  const proof = createRollupCachedModuleProof(
    NAME,
    (id) => id.replace(/\?.*$/, "").endsWith(".ts"),
    () => state.options,
    bridge ?? (() => undefined),
    (id) => id.replace(/\?.*$/, ""),
  );
  return {
    ask: (meta?: Record<string, unknown>, id = "main.ts"): boolean =>
      proof.moved({ id, ...(meta === undefined ? {} : { meta }) }),
    proof,
    state,
  };
}

function assertRecords(
  root: string,
  file: string,
  digest: string,
  write: Write,
): void {
  const { ask, proof, state } = createProof();
  const deliver = (current: string) =>
    proof.deliver({ options: "A", record: { digest: current, file } });

  // 1. What the delivery carries.
  const delivered = deliver(digest);
  const managed = {
    [NAME]: { options: "A", record: { digest, file, privateStorage: true } },
  };
  proof.begin();
  assert.equal(ask(delivered), false, "a delivery that still holds is served");
  state.options = "B";
  assert.equal(ask(delivered), true, "one compiled under other options runs");
  state.options = "A";
  assert.equal(
    ask(managed),
    true,
    "ordinary bytes cannot prove managed storage",
  );
  proof.begin();
  assert.equal(ask(managed), true);
  assert.equal(
    ask(delivered),
    false,
    "managed refusal cannot affect ordinary storage",
  );
  const bare = proof.deliver({ options: "A" });
  assert.equal(ask(bare), false, "no project was consulted");
  state.options = "B";
  assert.equal(ask(bare), true);
  state.options = "A";
  assert.equal(ask(proof.deliver(null)), true, "a volatile delivery runs");
  assert.equal(ask(), true, "a module with no delivery runs");
  assert.equal(ask({ [NAME]: { options: "A", record: 1 } }), true);
  const orphan = { digest, file: path.join(root, "gone.json") };
  assert.equal(
    ask({ [NAME]: { options: "A", record: orphan } }),
    true,
    "a delivery whose record is gone runs",
  );
  assert.equal(ask(undefined, "main.css"), false, "not the adapter's module");

  // 2. The record moved.
  const first = write(file, 1);
  proof.begin();
  assert.equal(ask(delivered), true, "the record's bytes moved since");
  const again = deliver(first);
  assert.equal(ask(again), false, "a delivery of the bytes now held is served");
  const second = write(file, 2);
  assert.equal(ask(again), false, "a build judges by the state it began with");
  proof.begin();
  assert.equal(ask(again), true);
  assert.equal(ask(again, "second.ts"), true);
  const fresh = deliver(second);
  assert.equal(ask(fresh), false);
  assert.equal(
    ask(again, "second.ts"),
    true,
    "another module still owes delivery",
  );
  proof.begin();
  assert.equal(ask(fresh), false);
}

/** A record that changed and cannot say so proves nothing for the build. */
function assertRefusedInvalidation(root: string, write: Write): void {
  // The superuser writes a read-only file.
  if (process.platform !== "win32" && process.getuid?.() === 0) return;
  const toolDirectory = fallbackToolDirectoryLocation(root);
  assert.ok(toolDirectory);
  const mark = { privateStorage: true as const };
  try {
    for (const [name, directory, storage, other] of [
      ["managed", toolDirectory, mark, {}],
      ["ordinary", path.join(root, "ordinary"), {}, mark],
    ] as const) {
      const file = path.join(directory, "records", "restored.json");
      const compiler = path.join(root, `repaired-${name}-compiler`);
      const digest = write(file, 0, {
        ...storage,
        recoveryTree: { file: compiler, digest: null },
      });
      const previous = fs.readFileSync(file);
      const { ask, proof } = createProof();
      const meta = proof.deliver({
        options: "A",
        record: { digest, file, ...storage },
      });
      assert.equal(ask(meta), false);
      fs.mkdirSync(compiler);
      fs.chmodSync(file, 0o444);
      try {
        proof.begin();
        assert.equal(
          ask(meta),
          true,
          `a stale ${name} record that refuses to move restores nothing`,
        );
        ask(
          { [NAME]: { options: "A", record: { digest, file, ...other } } },
          "other.ts",
        );
        assert.equal(ask(meta, "sibling.ts"), true);
        assert.deepEqual(fs.readFileSync(file), previous);
      } finally {
        fs.chmodSync(file, 0o600);
      }
    }
  } finally {
    fs.rmSync(toolDirectory, { force: true, recursive: true });
  }
}

function assertWatchingSession(
  file: string,
  digest: string,
  write: Write,
): void {
  const asked: unknown[][] = [];
  let owed = false;
  let open = true;
  const { ask, proof, state } = createProof(() =>
    open
      ? {
          owes: (...question) => {
            asked.push(question);
            return owed;
          },
        }
      : undefined,
  );
  const current = write(file, 3);
  const meta = proof.deliver({
    options: "A",
    record: { digest, file, state: "session:1" },
  });
  proof.begin();
  // The record moved with an edit that does not reach this module.
  assert.notEqual(current, digest);
  assert.equal(ask(meta, "main.ts?v=1"), false);
  owed = true;
  assert.equal(ask(meta), true);
  const question = [file, { file: "main.ts", state: "session:1" }];
  assert.deepEqual(asked.splice(0), [question, question]);

  owed = false;
  assert.equal(ask(), true, "the bridge cannot vouch for an unknown delivery");
  assert.equal(ask(proof.deliver(null)), true);
  assert.equal(ask(undefined, "main.css"), false);
  state.options = "B";
  assert.equal(ask(meta), true);
  state.options = "A";
  assert.deepEqual(asked, []);

  open = false;
  assert.equal(ask(meta), true, "without a session the record decides");
}
