import type { CompilerArchives } from "../../../utils/src/CompilerArchives";
import { BatchWorkspace } from "../batch/BatchWorkspace";
import { case_evidence_backend_claims_activate_after_generation } from "./evidence/scenes/case_evidence_backend_claims_activate_after_generation";

/**
 * Verifies the backend graph's real generated-workspace activation boundary.
 *
 * This entry restores one deleted ordinary benchmark feature test. The Evidence
 * consumer cases run under the `evidence.consumer` boundary
 * (`test_e2e_evidence_boundary`).
 *
 * 1. Prepare the actual generated todo workspace once through its owning API.
 * 2. Collect disabled controls and every staged claim's activation verdict.
 *
 * The generated workspace installs released @nestia/core, so the boundary
 * records a planned skip instead of calling this entry until nestia adopts
 * TypeScript 7.1.
 *
 * @evidence contracts/testing.md#behavioral-verification The scenario judges actual generation and compiler gates, named obligations and generated package-accessor coverage; this entry only supplies discovery.
 * @evidence contracts/testing.md#independent-expectations The scenario owns independently derived instruction, heading and generated-accessor expectations.
 * @evidence contracts/testing.md#distinguishing-cases Disabled owner success, all enabled claim populations and installed package accessor completeness remain distinct scenario assertions.
 * @evidence contracts/testing.md#execution-ownership The evidence.backend boundary awaits this batch, which awaits the backend scenario; evidence.consumer (test_e2e_evidence_boundary) calls the Evidence consumer cases.
 * @evidence contracts/e2e.md#necessary-boundary The scenario crosses actual materialization, pnpm workspace links, Prisma/SDK generation and compiler diagnostic transport; this entry adds no extra process.
 * @evidence contracts/e2e.md#shared-execution The caller's compiler archive owner supplies the exact SDK/platform bytes to the generated installation. The shared batch workspace supplies that owner. The candidate runs Prisma generation once per authored schema state; backend-only packages still pack normally.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The awaited scenario owns its generated inputs and unknown-reader retention; this entry starts no parallel reader or mutation.
 * @evidence contracts/e2e.md#preserved-coverage Restores only the ordinary backend activation contract from #1599. Other legacy benchmark tests and measured campaigns remain outside this entry.
 */
export async function test_e2e_evidence_batch(
  compilerArchives?: CompilerArchives.Owner,
): Promise<void> {
  await case_evidence_backend_claims_activate_after_generation(
    undefined,
    compilerArchives ?? (await BatchWorkspace.open()).compilerArchives,
    { reuseGeneratedClient: compilerArchives !== undefined },
  );
}
