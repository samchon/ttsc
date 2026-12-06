import { TestProject, TestUnpluginProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import path from "node:path";

import type { CapturedPlugin } from "../../../../internal/unplugin/internal/adapter-bun-register/CapturedPlugin";
import { captureLoader } from "../../../../internal/unplugin/internal/adapter-bun-register/captureLoader";
import { importFreshBunRegister } from "../../../../internal/unplugin/internal/adapter-bun-register/importFreshBunRegister";
import { requireFreshBunRegister } from "../../../../internal/unplugin/internal/adapter-bun-register/requireFreshBunRegister";
import { withBunRuntime } from "../../../../internal/unplugin/internal/adapter-bun-register/withBunRuntime";

/**
 * Verifies explicit `register(options)` calls cannot be shadowed by the
 * auto-registered default loader.
 *
 * Bun uses the first matching `onLoad` hook and does not fall through to a
 * later overlapping plugin (oven-sh/bun#20583). The module auto-registers on
 * import, so a caller importing it to reach `register(options)` would get a
 * default plugin registered first that shadows the explicit one. The entry must
 * register exactly one loader whose effective options are resolved on first
 * load, so calls before that boundary are last-write-wins and calls after it
 * cannot change the session. Evaluating the second package condition must not
 * erase options supplied through the first.
 *
 * 1. Import the ESM entry, register explicit options, then require the CommonJS
 *    entry.
 * 2. Assert one loader exists and the CommonJS registration preserves the ESM
 *    options.
 * 3. Assert the explicit options transform, and a later `register` cannot change
 *    the running session.
 *
 * @evidence contracts/testing.md#behavioral-verification ESM/CJS evaluation captures one loader; pre-load B options beat A without later object mutation, equal locked calls succeed, C changes throw, and missing load rejects ENOENT.
 * @evidence contracts/testing.md#independent-expectations Literal B:plugin versus MUTATED:/C output and locked-options error follow last-write-before-first-load contract.
 * @evidence contracts/testing.md#distinguishing-cases Two module conditions, pending missing load, detached option snapshot, equal and different locked registrations.
 * @evidence contracts/testing.md#execution-ownership Promoted native-plugin E2E entry test_bun_register_explicit_options_are_not_shadowed_in_same_runtime_order is invoked by unpluginBoundaries under unplugin.bun-lifecycle (via runCandidateBoundaries); its body owns the cases above.
 * @evidence contracts/e2e.md#necessary-boundary Built module conditions and native loader execute under a temporary Bun global; actual Bun plugin precedence remains simulated.
 * @evidence contracts/e2e.md#shared-execution Built ESM/CJS entries reuse captured runtime within each order; separate scopes isolate registration histories. The shared family borrows the default preload's completed native project after staging the original empty config plugins; explicit A/B options still come from built registrations, not the config.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Fresh module-entry helpers and local captured arrays separate runtime histories; temporary Bun descriptors are restored exactly in finally. Preservation/missing-input and native B output use separate captured runtimes. The shared root is terminal after awaited B delivery, with no subsequent mutation. Captured loader sessions have no per-case disposal assertion; process exit bounds their lifetime.
 * @evidence contracts/e2e.md#preserved-coverage Retained assertions: eSM/CJS evaluation captures one loader; pre-load B options beat A without later object mutation, equal locked calls succeed, C changes throw, and missing load rejects ENOENT. No portable assertion is transferred or waived; the stated boundary and oracle limitations remain.
 */
export async function test_bun_register_explicit_options_are_not_shadowed_in_same_runtime_order(
  preparedRoot?: string,
): Promise<void> {
  const preservationCaptured: CapturedPlugin[] = [];
  await withBunRuntime(preservationCaptured, async () => {
    const registerEsm = await importFreshBunRegister();
    const preserved = {
      plugins: [
        {
          transform: "./plugin.cjs",
          name: "prefix",
          prefix: "PRESERVED:",
        },
      ],
    };
    registerEsm(preserved);

    const registerCjs = requireFreshBunRegister();
    assert.equal(
      preservationCaptured.length,
      1,
      "evaluating the CommonJS condition must keep the existing loader",
    );
    const loader = await captureLoader(preservationCaptured[0]!);
    const missing = path.join(
      TestProject.tmpdir("ttsc-bun-register-pending-"),
      "missing.ts",
    );
    const pending = loader({ path: missing });

    assert.doesNotThrow(
      () => registerCjs(preserved),
      "the CommonJS condition must preserve options supplied through ESM",
    );
    await assert.rejects(pending, /ENOENT/);
  });

  const captured: CapturedPlugin[] = [];
  await withBunRuntime(captured, async () => {
    const registerEsm = await importFreshBunRegister();

    // Import-time auto-registration produced exactly one loader.
    assert.equal(captured.length, 1);
    const registerCjs = requireFreshBunRegister();
    assert.equal(
      captured.length,
      1,
      "requiring the CommonJS condition after the ESM preload must share its loader",
    );
    const loader = await captureLoader(captured[0]!);

    // Calls through both conditions after setup but before the first load
    // replace one detached snapshot without adding a shadowing loader.
    registerEsm({
      plugins: [{ transform: "./plugin.cjs", name: "prefix", prefix: "A:" }],
    });
    const supplied = {
      plugins: [{ transform: "./plugin.cjs", name: "prefix", prefix: "B:" }],
    };
    registerCjs(supplied);
    supplied.plugins[0]!.prefix = "MUTATED:";
    assert.equal(captured.length, 1);

    const root =
      preparedRoot ?? TestUnpluginProject.createProject({ plugins: [] });
    const pending = loader({ path: TestUnpluginProject.mainFile(root) });

    // Handler entry locks synchronously before its first await. An equal call
    // is idempotent, while a different one cannot win an I/O race.
    registerEsm({
      plugins: [{ transform: "./plugin.cjs", name: "prefix", prefix: "B:" }],
    });
    assert.throws(
      () =>
        registerCjs({
          plugins: [
            { transform: "./plugin.cjs", name: "prefix", prefix: "C:" },
          ],
        }),
      /options are locked[\s\S]*Restart the Bun process/,
    );
    assert.equal(captured.length, 1);
    const output = await pending;
    assert.match(output.contents, /"B:plugin"/);
    assert.doesNotMatch(output.contents, /MUTATED:|"C:plugin"/);
  });
}
