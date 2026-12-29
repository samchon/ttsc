import assert from "node:assert/strict";

import { NativePluginArguments } from "../../../../../packages/ttsc/src/compiler/internal/build/NativePluginArguments";
import { linkedNativeCheck } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/linkedNativeCheck";
import { linkedTransformPlugins } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/linkedTransformPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";

/**
 * Verifies linked transform selection keeps the caller's descriptor identities.
 *
 * A linked check source and an executable transform own different host roles;
 * neither belongs in a manifest of linked transform libraries.
 *
 * 1. Interleave two linked transforms with both neighboring ownership kinds.
 * 2. Require the authored transform order and each original object identity.
 * 3. Require an empty result for no descriptors or only excluded descriptors.
 * 4. Count serialization and compare argument and registration membership.
 * 5. List the plugins of a host whose environment asks for the check, and of one
 *    that lacks its mode or its arguments.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual linkedTransformPlugins collector and its ownership predicate, asserting selected descriptors, reference identity and unchanged input order rather than predicting the manifest through another filter.
 * @evidence contracts/testing.md#independent-expectations Two authored transform/linked descriptors are the literal accepted population. A check/linked descriptor lacks transform stage, and transform/executable lacks linked ownership; expected arrays list these contract distinctions independently of the implementation.
 * @evidence contracts/testing.md#distinguishing-cases Interleaved accepted pairs establish order and identity, each adjacent stage/kind rejection is exercised, and empty/all-rejected input require empty arrays. The sidecar environment case separately owns publication and inherited payload clearing.
 * @evidence contracts/testing.md#execution-ownership This named source unit invokes the exported owning collector on full typed descriptor data. It starts no producer or host, reads no fixture filesystem and does not install a consumer.
 */
export function test_linked_transform_plugins_preserves_selected_order_and_identity(): void {
  const descriptor = (
    name: string,
    stage: ITtscLoadedNativePlugin["stage"],
    kind: ITtscLoadedNativePlugin["kind"],
  ): ITtscLoadedNativePlugin => ({
    binary: `${name}-host`,
    config: { name },
    kind,
    name,
    source: `${name}-source`,
    stage,
  });
  const first = descriptor("first", "transform", "linked");
  const check = descriptor("check", "check", "linked");
  const executable = descriptor("executable", "transform", "executable");
  const second = descriptor("second", "transform", "linked");
  const input = [first, check, executable, second];
  const selected = linkedTransformPlugins(input);
  assert.deepEqual(selected, [first, second]);
  assert.equal(selected[0], first);
  assert.equal(selected[1], second);
  assert.deepEqual(input, [first, check, executable, second]);
  assert.deepEqual(linkedTransformPlugins([check]), []);
  assert.deepEqual(linkedTransformPlugins([executable]), []);
  assert.deepEqual(linkedTransformPlugins([]), []);

  let encodings = 0;
  first.config = {
    toJSON() {
      ++encodings;
      return { name: "first" };
    },
  };
  const all = NativePluginArguments.transformManifest(selected, true, check);
  assert.equal(encodings, 1);
  assert.equal(all.linked, all.argv);
  const flags = [
    "--tsconfig=b.json",
    "--cwd=workspace",
    "--project-root=workspace",
  ];
  const prefiltered = linkedNativeCheck.environment(
    undefined,
    flags,
    "transform",
  );
  assert.deepEqual(
    prefiltered,
    linkedNativeCheck.environment(
      undefined,
      [flags[0]!, "--plugins-json=" + all.argv, ...flags.slice(1)],
      "transform",
    ),
  );
  assert.deepEqual(JSON.parse(prefiltered.TTSC_LINKED_LINT_ARGS!), flags);
  assert.equal(prefiltered.TTSC_LINKED_CHECK_DIAGNOSTICS, "transform");
  const names = (text: string) =>
    (JSON.parse(text) as { name: string }[]).map((entry) => entry.name);
  assert.deepEqual(names(all.argv), ["first", "second", "check"]);
  const mixed = NativePluginArguments.transformManifest(
    [first, executable, second],
    false,
  );
  assert.deepEqual(names(mixed.argv), ["first", "executable", "second"]);
  assert.deepEqual(mixed.linked, [first, second]);
  check.linkedCheck = true;
  const { manifest } = NativePluginArguments.transformHost(selected, input, {
    TTSC_LINKED_CHECK_DIAGNOSTICS: "1",
    TTSC_LINKED_LINT_ARGS: "[]",
  });
  assert.deepEqual(names(manifest.argv), ["first", "second"]);
  assert.deepEqual(manifest.linked, [first, second, check]);

  // 5.
  for (const [mode, args, expected] of [
    ["1", "[]", [first, second, check]],
    ["transform", "[]", [first, second, check]],
    ["0", "[]", [first, second]],
    ["1", undefined, [first, second]],
  ] as const) {
    const told: Record<string, string | undefined> = {
      TTSC_LINKED_CHECK_DIAGNOSTICS: mode,
      TTSC_LINKED_LINT_ARGS: args,
    };
    assert.deepEqual(
      linkedNativeCheck.plugins(input, (name) => told[name]),
      expected,
    );
  }
}
