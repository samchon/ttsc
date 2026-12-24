import assert from "node:assert/strict";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { descriptorRecordEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/load/descriptorRecordEnvironment";

/**
 * Verifies a descriptor child receives only this load's selected record root.
 *
 * 1. Give an effective environment a stale private root and a case alias.
 * 2. Omit the selected store; no spelling a native lookup reads may stay.
 * 3. Select a different root, which the lookup must then find.
 *
 * @evidence contracts/testing.md#behavioral-verification Builds the actual environment of a descriptor child and reads it by the name rule of the running system, the one process creation follows.
 * @evidence contracts/testing.md#independent-expectations Authored stale and selected root texts define the expected lookups; the original environment must remain unchanged.
 * @evidence contracts/testing.md#distinguishing-cases Absent versus selected cache authority distinguishes inherited stale values from this invocation; a case alias checks Windows native environment identity without changing POSIX's distinct spelling.
 * @evidence contracts/testing.md#execution-ownership A unit over literal environments; it starts nothing and writes nothing.
 */
export function test_descriptor_record_environment_ignores_inherited_cache_root(): void {
  const stale = "stale-record-root";
  const selected = "selected-record-root";
  const inherited = {
    TTSC_PLUGIN_RECORD_ROOT: stale,
    ttsc_plugin_record_root: "stale-alias",
    TTSC_UNRELATED_VALUE: "keep",
  };

  const absent = descriptorRecordEnvironment(inherited, undefined);
  assert.equal(
    SidecarEnvironment.read(absent, "TTSC_PLUGIN_RECORD_ROOT"),
    undefined,
  );
  assert.equal(absent.TTSC_UNRELATED_VALUE, "keep");
  if (process.platform === "win32")
    assert.equal(Object.hasOwn(absent, "ttsc_plugin_record_root"), false);
  else assert.equal(absent.ttsc_plugin_record_root, "stale-alias");

  const current = descriptorRecordEnvironment(inherited, selected);
  assert.equal(
    SidecarEnvironment.read(current, "TTSC_PLUGIN_RECORD_ROOT"),
    selected,
  );
  assert.equal(current.TTSC_UNRELATED_VALUE, "keep");
  assert.equal(inherited.TTSC_PLUGIN_RECORD_ROOT, stale);
  assert.equal(inherited.ttsc_plugin_record_root, "stale-alias");
}
