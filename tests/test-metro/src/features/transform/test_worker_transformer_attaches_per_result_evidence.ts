import { assertWorkerTransformerAttachesEvidence } from "../../internal/metro-worker-evidence";

/**
 * Verifies the Metro worker transformer wrapper attaches per-call evidence to
 * each original transform response and delegates cache-key requests.
 *
 * 1. Run concurrent wrapper transforms whose original worker records clean,
 *    volatile and absent evidence through the production async context.
 * 2. Assert each response preserves original fields and carries its own evidence
 *    without cross-call leakage.
 * 3. Assert the original worker receives every transform argument unchanged and
 *    cache-key delegation forwards config/options or returns an empty
 *    contribution when the original callback is absent.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls production worker.transform and worker.getCacheKey with temporary CommonJS original worker modules, asserting preserved response fields, per-call evidence and delegated key results.
 * @evidence contracts/testing.md#independent-expectations Literal fixture paths, response markers, forwarded argument references and delegated key strings define each expected value.
 * @evidence contracts/testing.md#distinguishing-cases Separates clean, volatile and absent evidence, concurrent calls, argument forwarding, delegated key presence, absent callback, project-relative original resolution, an unrecorded worker, a result that is no object, and a worker only the adapter or nobody can find.
 * @evidence contracts/testing.md#execution-ownership One source unit owns temporary project/worker fixtures in-process, restores its bridge and environment and removes both roots in finally.
 */
export const test_worker_transformer_attaches_per_result_evidence =
  async () => {
    await assertWorkerTransformerAttachesEvidence();
  };
