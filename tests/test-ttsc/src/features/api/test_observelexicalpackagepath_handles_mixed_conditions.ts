import assert from "node:assert/strict";

import {
  type ObserveLexicalPackageTransport,
  observeLexicalPackagePath,
} from "../../../../../packages/ttsc/src/compiler/internal/project/observeLexicalPackagePath";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies `observeLexicalPackagePath` reuses its worker across mixed condition
 * calls when `registerHooks` is supported, replaces mismatched startup-option
 * workers when hooks are unavailable, and retires workers on timeout or
 * transport failure.
 *
 * 1. With `supportsRequestHooks: true`, call first with `["import"]` and then with
 *    `undefined`: only ONE worker starts (with unconditioned startup options)
 *    and both calls return their resolved paths.
 * 2. With `supportsRequestHooks: false`, call first with `["import"]` and then
 *    with `undefined`: the mismatched worker is terminated and replaced with an
 *    unconditioned worker, and both calls succeed.
 * 3. On timeout, postMessage throw, or startup throw, the worker is retired and
 *    subsequent calls return `undefined` without restarting it.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `observeLexicalPackagePath` through its injectable `ObserveLexicalPackageTransport` seam across hook-supported, non-hook, timeout, and error paths.
 * @evidence contracts/testing.md#independent-expectations Startup counts, termination counts, startup option lists, and returned paths are independently authored assertions.
 * @evidence contracts/testing.md#distinguishing-cases Hook-enabled single-worker reuse contrasts with hook-disabled replacement; timeout/error permanent retirement contrasts with condition-change replacement.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit using synchronous MessagePort replies; spawns no worker thread and waits zero real time.
 */
export function test_observelexicalpackagepath_handles_mixed_conditions(): void {
  const ledger = new TestFailureLedger();

  ledger.row(
    "supportsRequestHooks=true reuses one base worker for mixed conditions",
    () => {
      const starts: (readonly string[])[] = [];
      let terminates = 0;
      const transport: ObserveLexicalPackageTransport = {
        supportsRequestHooks: true,
        state: { unavailable: false },
        start(options) {
          starts.push(options);
          return {
            postMessage({ conditions, reply }) {
              reply.postMessage({
                selected: conditions?.includes("import")
                  ? "/pkg/esm.js"
                  : "/pkg/cjs.js",
                conditionsApplied: conditions !== undefined,
              });
              reply.close();
            },
            terminate: async () => {
              terminates += 1;
              return 0;
            },
          };
        },
        wait: () => "ok",
      };

      assert.equal(
        observeLexicalPackagePath(
          "/app/tsconfig.json",
          "demo",
          ["import"],
          transport,
        ),
        "/pkg/esm.js",
      );
      assert.equal(
        observeLexicalPackagePath(
          "/app/tsconfig.json",
          "demo",
          undefined,
          transport,
        ),
        "/pkg/cjs.js",
      );
      assert.equal(starts.length, 1, "one base worker serves both calls");
      assert.equal(
        starts[0]!.some((flag) => flag.startsWith("--conditions=")),
        false,
        "base worker omits per-call conditions",
      );
      assert.equal(terminates, 0);
    },
  );

  ledger.row(
    "supportsRequestHooks=false replaces worker when optionsKey changes",
    () => {
      const starts: (readonly string[])[] = [];
      let terminates = 0;
      const transport: ObserveLexicalPackageTransport = {
        supportsRequestHooks: false,
        state: { unavailable: false },
        start(options) {
          starts.push(options);
          const hasImport = options.includes("--conditions=import");
          return {
            postMessage({ reply }) {
              reply.postMessage({
                selected: hasImport ? "/pkg/esm.js" : "/pkg/cjs.js",
                conditionsApplied: false,
              });
              reply.close();
            },
            terminate: async () => {
              terminates += 1;
              return 0;
            },
          };
        },
        wait: () => "ok",
      };

      assert.equal(
        observeLexicalPackagePath(
          "/app/tsconfig.json",
          "demo",
          ["import"],
          transport,
        ),
        "/pkg/esm.js",
      );
      assert.equal(
        observeLexicalPackagePath(
          "/app/tsconfig.json",
          "demo",
          undefined,
          transport,
        ),
        "/pkg/cjs.js",
      );
      assert.equal(starts.length, 2);
      assert.equal(terminates, 1);
    },
  );

  ledger.row(
    "timeout and transport errors retire worker and stop retrying",
    () => {
      let starts = 0;
      let terminates = 0;
      const timeoutTransport: ObserveLexicalPackageTransport = {
        supportsRequestHooks: true,
        state: { unavailable: false },
        start() {
          starts += 1;
          return {
            postMessage() {},
            terminate: async () => {
              terminates += 1;
              return 0;
            },
          };
        },
        wait: () => "timed-out",
      };
      assert.equal(
        observeLexicalPackagePath(
          "/app/tsconfig.json",
          "demo",
          undefined,
          timeoutTransport,
        ),
        undefined,
      );
      assert.equal(
        observeLexicalPackagePath(
          "/app/tsconfig.json",
          "demo",
          undefined,
          timeoutTransport,
        ),
        undefined,
      );
      assert.equal(starts, 1, "does not restart after timeout retirement");
      assert.equal(terminates, 1);

      let throwStarts = 0;
      const failingStart: ObserveLexicalPackageTransport = {
        supportsRequestHooks: true,
        state: { unavailable: false },
        start() {
          throwStarts += 1;
          throw new Error("worker unavailable");
        },
        wait: () => "ok",
      };
      assert.equal(
        observeLexicalPackagePath(
          "/app/tsconfig.json",
          "demo",
          undefined,
          failingStart,
        ),
        undefined,
      );
      assert.equal(
        observeLexicalPackagePath(
          "/app/tsconfig.json",
          "demo",
          undefined,
          failingStart,
        ),
        undefined,
      );
      assert.equal(throwStarts, 1);
    },
  );

  ledger.throwIfFailed("observeLexicalPackagePath verification failed");
}
