import assert from "node:assert/strict";
import path from "node:path";

import type { FilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";
import { RecursiveFsWatchBinding } from "../../../../../packages/ttsc/src/launcher/internal/watch/RecursiveFsWatchBinding";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { FakeRecursiveWatch } from "../../internal/FakeRecursiveWatch";

/**
 * Verifies the fallback releases a failed registration exactly once (#3201).
 *
 * 1. Keep a healthy tree and fail a second tree during error subscription.
 * 2. Deliver events and errors during and after close, which can also fail.
 * 3. Repeat with successful registration and require a notice on the survivor.
 *
 * @evidence contracts/testing.md#behavioral-verification The binding owns real subscription, release and rebuild scheduling over an authored backend.
 * @evidence contracts/testing.md#independent-expectations Only the healthy tree can receive the rebuild. The failing handle closes once and both thrown objects retain their order.
 * @evidence contracts/testing.md#distinguishing-cases A subscription can throw or synchronously report failure. A close can succeed or fail with and without a setup error.
 * @evidence contracts/testing.md#execution-ownership The fake watch and guarded timers need no native watch, I/O or elapsed time.
 */
export function test_recursive_fs_watch_binding_releases_failed_registrations(): void {
  for (const mode of ["throw", "report", "live"])
    for (const broken of [false, true]) {
      const native = new FakeRecursiveWatch();
      const setup = new Error("subscription");
      const closing = new Error("close");
      const healthy = path.resolve("healthy");
      const other = path.resolve("other");
      const heard: string[] = [];
      const open = ((
        location: string,
        options: { persistent: true },
        listener: (event: string, filename: string | null) => void,
      ) => {
        const watcher = native.watch(location, options, listener);
        if (location === healthy) return watcher;
        return {
          on(event: "error", fail: (error: Error) => void) {
            watcher.on(event, fail);
            if (mode === "throw") throw setup;
            if (mode === "report") fail(setup);
          },
          close() {
            watcher.close();
            listener("change", "during");
            native.opened[1]!.fail(closing);
            if (broken) throw closing;
          },
        };
      }) as unknown as FilesystemWatch;
      const binding = new RecursiveFsWatchBinding(open);
      const stop = binding.watch(healthy, () => heard.push("gap"), assert.fail);
      const register = () =>
        binding.watch(
          other,
          () => heard.push("event"),
          () => heard.push("error"),
        );
      try {
        expireAllTimers();
        heard.length = 0;
        if (mode === "live") {
          const end = register();
          expireAllTimers();
          heard.length = 0;
          if (broken) assert.throws(end, (error: unknown) => error === closing);
          else end();
          end();
        } else
          assert.throws(register, (error: unknown) => {
            if (!broken) return error === setup;
            assert.ok(error instanceof AggregateError);
            assert.equal(error.errors.length, 2);
            assert.equal(error.errors[0], setup);
            assert.equal(error.errors[1], closing);
            return true;
          });
        const retired = native.opened[1]!;
        assert.equal(retired.closes, 1, "unreleased recursive watch");
        retired.listener("change", "late");
        retired.fail(closing);
        assert.deepEqual(heard, []);
        assert.deepEqual(expireAllTimers(), [200]);
        assert.deepEqual(heard, ["gap"]);
      } finally {
        stop();
      }
      assert.deepEqual(expireAllTimers(), []);
    }
}
