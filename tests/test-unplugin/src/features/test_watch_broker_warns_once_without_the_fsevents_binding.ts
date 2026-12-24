import assert from "node:assert/strict";
import fs from "node:fs";

import { fseventsBindingPath } from "../../../../packages/unplugin/src/core/transform/tracker/broker/fseventsBindingPath";
import { warnMissingFseventsBinding } from "../../../../packages/unplugin/src/core/transform/tracker/broker/warnMissingFseventsBinding";

/**
 * Verifies the watch broker says once, with its remedy, that macOS
 * notifications are off because the `fsevents` binding is missing
 * (samchon/ttsc#1425).
 *
 * Without the binding, every macOS registration is reported failed, which is
 * correct but makes each delivery validate its inputs against the disk. An
 * install that omitted optional dependencies would otherwise only be noticed as
 * slowness.
 *
 * 1. Resolve the binding from an installation with it, and from one without it.
 * 2. Listen for Node process warnings, and warn twice.
 * 3. Assert exactly one warning with its code, whose message names the `fsevents`
 *    binding, the word `optional`, and a second `npm install`, which is what
 *    restores a binding npm dropped (samchon/ttsc#2962).
 *
 * @evidence contracts/testing.md#behavioral-verification warnMissingFseventsBinding emits exactly one process warning, with the TTSC_FSEVENTS_MISSING code, whose message contains `fsevents`, the word optional and the second install, after two calls.
 * @evidence contracts/testing.md#independent-expectations The literal TTSC_FSEVENTS_MISSING code and the one-message requirement identify the documented capability warning; the command is the one an installation run on macOS proved to restore the binding.
 * @evidence contracts/testing.md#distinguishing-cases First and repeated call distinguish warning creation from suppression, and next-tick dispatch is observed before removing the listener.
 * @evidence contracts/testing.md#execution-ownership This entry calls the warning function directly, owns its temporary warning listener and later-tick completion, resolves the binding without loading it, and starts no watcher.
 */
export async function test_watch_broker_warns_once_without_the_fsevents_binding(): Promise<void> {
  const asked: string[] = [];
  assert.equal(
    fseventsBindingPath((specifier) => {
      asked.push(specifier);
      return "/installed/fsevents.js";
    }),
    "/installed/fsevents.js",
  );
  assert.deepEqual(asked, ["fsevents"]);
  assert.equal(
    fseventsBindingPath(() => {
      throw new Error("not installed");
    }),
    null,
  );
  // The package's own resolver answers for this installation.
  const installed = fseventsBindingPath();
  assert.ok(installed === null || fs.existsSync(installed));
  if (process.platform === "darwin") assert.ok(installed);

  const warnings: string[] = [];
  const listen = (warning: Error & { code?: string }): void => {
    if (warning.code === "TTSC_FSEVENTS_MISSING") {
      warnings.push(warning.message);
    }
  };
  process.on("warning", listen);
  try {
    warnMissingFseventsBinding();
    warnMissingFseventsBinding();
    // Node dispatches a process warning on a later tick.
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.off("warning", listen);
  }
  assert.equal(warnings.length, 1, "one warning per process");
  assert.ok(warnings[0]!.includes("`fsevents`"));
  assert.ok(warnings[0]!.includes("optional"));
  assert.ok(warnings[0]!.includes("`npm install` once more"));
}
