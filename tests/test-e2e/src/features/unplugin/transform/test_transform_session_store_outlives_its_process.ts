import { TestProject, TestUnpluginRuntime } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { pathIsWithin } from "../../../../../../packages/unplugin/lib/core/transform/filesystem/pathIsWithin.mjs";
import { E2eProcessTrace } from "../../../../../utils/src/E2eProcessTrace";

const { spawnSync } = E2eProcessTrace;

/**
 * Verifies Next worker inheritance and fresh-process store persistence in one
 * private workspace.
 *
 * The Next configuration process starts one worker. After both exit, the
 * worker's actual PID supplies legacy cleanup; a fresh API process proves the
 * persistent store survives and opens under the same user.
 *
 * 1. Open through Next and observe its worker inheriting the store.
 * 2. Reopen through a fresh API process after the original children exit,
 *    retaining the live and foreign directories while reclaiming dead owners.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual Next adapter opens a store inherited by its child worker; two direct API calls in distinct processes report the same persisted store. Literal location, owner-mode and dead/live/foreign directory assertions retain the original entries' meanings.
 * @evidence contracts/testing.md#independent-expectations Actual child exit and ESRCH establish terminated owners independently of product liveness. Authored paths and platform mode bits provide the original independent expectations; no compiled publication is inferred from a directory's existence.
 * @evidence contracts/testing.md#distinguishing-cases Keeps inherited versus freshly opened sessions, outside-project versus owned temp storage and persistent versus dead/live/foreign legacy directories. Independent process and store phases collect failures; unavailable child state explicitly blocks dependent PID assertions.
 * @evidence contracts/testing.md#execution-ownership The unplugin.process-session receipt awaits this function. A Next process, its worker and a later API process exercise the real shared store. Source units own shared-identity, external-input and claim decisions.
 * @evidence contracts/e2e.md#necessary-boundary Real environment inheritance, process termination, cross-process persistence and OS permissions require the actual process/filesystem boundary. Direct option units cannot establish those connections.
 * @evidence contracts/e2e.md#shared-execution Three actual children serve every phase: Next, its worker and the fresh opener. The completed worker's PID is reused as the independent dead-owner witness.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The opener owns a temporary root below the inherited physical system temp, outside the checkout. Its child environment clears inherited session capability and selects that root. Synchronous process completion precedes PID and filesystem checks.
 * @evidence contracts/e2e.md#preserved-coverage Original Next seven location/inheritance/cleanup/lifetime assertions, both API success checks and persistent/dead/live/foreign/mode assertions execute here. The first API call follows Next opening in the same fresh process; the second independently opens with its inherited capability cleared. The claim transitions belong to the shared-compile units: publication, fingerprint and forced compile to test_shared_compile_refutation_excludes_only_the_read_payload, malformed envelopes to test_shared_publication_refuses_every_malformed_field, takeover and fencing to test_shared_compile_former_holder_neither_publishes_nor_touches_its_successor and an unusable store to test_shared_compile_store_survives_refused_operations. unplugin.shared-compile recovers from a holder process that really died.
 */
export async function test_transform_session_store_outlives_its_process(): Promise<void> {
  const inherited = fs.realpathSync.native(
    process.env.E2E_INHERITED_TMPDIR ?? os.tmpdir(),
  );
  const repository = fs.realpathSync.native(TestProject.WORKSPACE_ROOT);
  assert.equal(
    pathIsWithin(inherited, repository),
    false,
    `The session opener needs the inherited system temporary directory outside ${repository}`,
  );
  const temporary = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-session-root-", inherited),
  );
  const user = process.getuid?.();
  const root = path.join(
    temporary,
    `ttsc-unplugin-sessions${user === undefined ? "" : `-${user}`}`,
  );
  fs.mkdirSync(root, { mode: 0o700, recursive: true });
  const errors: Error[] = [];
  const check = (label: string, body: () => void): void => {
    try {
      body();
    } catch (error) {
      errors.push(new Error(label, { cause: error }));
    }
  };
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TEMP: temporary,
    TMP: temporary,
    TMPDIR: temporary,
  };
  delete env.TTSC_UNPLUGIN_TRANSFORM_SESSION;
  const script = [
    'const fs = await import("node:fs");',
    'const os = await import("node:os");',
    'const path = await import("node:path");',
    `const { execFileSync } = (await import("node:module")).createRequire(import.meta.url)(${JSON.stringify(E2eProcessTrace.runtimePath)});`,
    "const user = process.getuid?.();",
    'const root = path.join(os.tmpdir(), `ttsc-unplugin-sessions${user === undefined ? "" : `-${user}`}`);',
    "fs.mkdirSync(root, { mode: 0o700, recursive: true });",
    'const orphan = path.join(root, "2147483646-orphan");',
    "try { process.kill(2147483646, 0); throw new Error('orphan fixture PID is alive'); } catch (error) { if (error.code !== 'ESRCH') throw error; }",
    "fs.mkdirSync(orphan, { recursive: true });",
    `const next = (await import(${JSON.stringify(TestUnpluginRuntime.libUrl("next"))})).default;`,
    "next({});",
    "const store = process.env.TTSC_UNPLUGIN_TRANSFORM_SESSION;",
    'const worker = JSON.parse(execFileSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify({ inherited: process.env.TTSC_UNPLUGIN_TRANSFORM_SESSION ?? \'\', pid: process.pid }))"]).toString());',
    "const inherited = worker.inherited;",
    `const api = await import(${JSON.stringify(TestUnpluginRuntime.libUrl("api"))});`,
    "const reopened = api.openTtscTransformSession();",
    "process.stdout.write(JSON.stringify({ exists: fs.existsSync(store), inherited, orphan: fs.existsSync(orphan), reopened, store, workerPid: worker.pid }));",
  ].join("\n");

  let report:
    | {
        exists: boolean;
        inherited: string;
        orphan: boolean;
        reopened: string;
        store: string;
        workerPid: number;
      }
    | undefined;
  check("Next opener and inherited worker", () => {
    const opened = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { cwd: process.cwd(), encoding: "utf8", env, windowsHide: true },
    );
    assert.equal(opened.status, 0, opened.stderr);
    const received = JSON.parse(opened.stdout);
    assert.ok(
      received !== null &&
        typeof received === "object" &&
        typeof received.store === "string" &&
        typeof received.reopened === "string" &&
        typeof received.inherited === "string" &&
        typeof received.exists === "boolean" &&
        typeof received.orphan === "boolean" &&
        Number.isSafeInteger(received.workerPid) &&
        received.workerPid > 0,
      "Next process returned a complete session and actual child-PID report",
    );
    report = received;
    check("Next absolute store", () =>
      assert.ok(path.isAbsolute(report!.store), report!.store),
    );
    check("Next live store", () =>
      assert.ok(report!.exists, "the store exists while its process runs"),
    );
    check("Next worker inheritance", () =>
      assert.equal(
        report!.inherited,
        report!.store,
        "a forked worker inherits it",
      ),
    );
    check("Next outside project", () =>
      assert.ok(
        !pathIsWithin(report!.store, process.cwd()),
        "the store lives outside the project",
      ),
    );
    check("Next owned temporary storage", () =>
      assert.ok(
        pathIsWithin(report!.store, temporary),
        "below the temporary directory",
      ),
    );
    check("Next dead legacy cleanup", () =>
      assert.equal(report!.orphan, false, "a dead process's store is removed"),
    );
    check("Next post-exit lifetime", () =>
      assert.equal(
        fs.existsSync(report!.store),
        true,
        "the store outlives its process",
      ),
    );
    check("Next and direct API same store", () =>
      assert.equal(report!.reopened, report!.store),
    );
  });
  const running = path.join(root, `${process.pid}-abc456`);
  fs.mkdirSync(running);
  let crashed: string | undefined;
  let unowned: string | undefined;
  if (report !== undefined) {
    const { workerPid } = report;
    check("exited worker PID witness", () => {
      // The completed child, rather than an authored PID value, is the witness.
      assert.throws(
        () => process.kill(workerPid, 0),
        (error: unknown) => (error as NodeJS.ErrnoException).code === "ESRCH",
        "the completed child is no longer alive",
      );
      crashed = path.join(root, `${workerPid}-abc123`);
      unowned = path.join(root, `${workerPid}-unrecognized`);
      fs.mkdirSync(crashed);
      fs.mkdirSync(unowned);
    });
  }
  check("fresh API process and persistent store", () => {
    const opened = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        [
          `const api = await import(${JSON.stringify(TestUnpluginRuntime.libUrl("api"))});`,
          "process.stdout.write(String(api.openTtscTransformSession()));",
        ].join("\n"),
      ],
      { encoding: "utf8", env, windowsHide: true },
    );
    assert.equal(opened.status, 0, opened.stderr);
    const second = opened.stdout;
    check("store per-user root", () =>
      assert.equal(path.dirname(second), root, "below the per-user root"),
    );
    check("store after creator exit", () =>
      assert.equal(fs.statSync(second).isDirectory(), true, "kept after exit"),
    );
    if (user !== undefined)
      check("store owner permissions", () =>
        assert.equal(fs.statSync(second).mode & 0o077, 0, "owner-only"),
      );
    check("live legacy store retained", () =>
      assert.equal(fs.existsSync(running), true, "a live process's store"),
    );
    if (report === undefined || crashed === undefined || unowned === undefined)
      throw new Error(
        "BLOCKED: failed Next/worker process supplies no retired PID or first store",
      );
    check("same store across fresh processes", () =>
      assert.equal(second, report!.store, "one store across processes"),
    );
    check("dead legacy store reclaimed", () =>
      assert.equal(fs.existsSync(crashed!), false, "a crashed process's store"),
    );
    check("foreign legacy directory retained", () =>
      assert.equal(
        fs.existsSync(unowned!),
        true,
        "a foreign directory is not a legacy store",
      ),
    );
  });
  if (errors.length !== 0)
    throw new AggregateError(errors, "session/worker family failures");
}
