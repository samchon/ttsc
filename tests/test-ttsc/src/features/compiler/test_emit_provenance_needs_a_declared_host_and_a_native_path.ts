import assert from "node:assert/strict";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { NativePluginArguments } from "../../../../../packages/ttsc/src/compiler/internal/build/NativePluginArguments";
import { PluginDescriptorAdmission } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginDescriptorAdmission";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a request for emit provenance is refused before the host
 * starts, because a host that ignores it would leave a build whose owners
 * nobody knows.
 *
 * 1. Name an absolute native path to a host that declares the capability.
 * 2. Name a relative path and two URLs to the same host.
 * 3. Name the absolute path to a host that denies the capability or states none,
 *    beside a linked plugin that declares it.
 *
 * @evidence contracts/testing.md#behavioral-verification The production composer accepts or refuses the destination, and the descriptors without the capability pass through the production admission.
 * @evidence contracts/testing.md#independent-expectations The refusals are whole messages written by hand.
 * @evidence contracts/testing.md#distinguishing-cases One host takes one path and refuses three; the capability of the linked plugin does not stand for the host.
 * @evidence contracts/testing.md#execution-ownership One temporary project without loaded plugins; no host starts.
 */
export function test_emit_provenance_needs_a_declared_host_and_a_native_path(): void {
  const root = TestProject.createProject({ "tsconfig.json": '{"files":[]}' });
  const execution = BuildExecution.resolveExecutionContext({
    binary: process.execPath,
    cwd: root,
    plugins: false,
  });
  const plugin = (
    kind: ITtscLoadedNativePlugin["kind"],
    capabilities: ITtscLoadedNativePlugin["capabilities"],
  ): ITtscLoadedNativePlugin => ({
    binary: process.execPath,
    capabilities,
    config: { transform: `@unit/${kind}` },
    kind,
    name: kind,
    source: root,
    stage: "transform",
  });
  const compose = (
    capabilities: ITtscLoadedNativePlugin["capabilities"],
    destination: string,
  ): string[] =>
    NativePluginArguments.createNativeBuildArgs(
      execution,
      {},
      [
        plugin("linked", { emitProvenance: true }),
        plugin("executable", capabilities),
      ],
      destination,
    );
  const absolute = path.join(root, "proof.json");
  const ledger = new TestFailureLedger();

  // 1. The one request that is accepted.
  ledger.row("an absolute path", () =>
    assert.ok(
      compose({ emitProvenance: true }, absolute).includes(
        `--emit-provenance-json=${absolute}`,
      ),
    ),
  );

  // 2. A destination that the host could read otherwise.
  for (const destination of [
    "relative-proof.json",
    "file:///proof.json",
    "https://example.com/proof.json",
  ])
    ledger.row(destination, () =>
      assert.throws(() => compose({ emitProvenance: true }, destination), {
        message:
          "ttsc: emit provenance destination must be an absolute native path",
      }),
    );

  // 3. A host that never promised a report.
  for (const capabilities of [undefined, { emitProvenance: false }] as const)
    ledger.row(`a host of ${JSON.stringify(capabilities)}`, () => {
      const raw = { source: root, capabilities };
      const admitted = PluginDescriptorAdmission.descriptor(raw, "@unit/raw");
      assert.equal(admitted, raw);
      assert.deepEqual(admitted.capabilities, capabilities);
      assert.throws(() => compose(admitted.capabilities, absolute), {
        message: "ttsc: native compiler host does not support emit provenance",
      });
    });
  ledger.throwIfFailed("A provenance request was judged wrongly");
}
