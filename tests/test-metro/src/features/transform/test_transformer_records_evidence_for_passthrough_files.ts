import { assertTransformerRecordsEvidenceForPassthroughFiles } from "../../internal/metro-transformer-evidence";

/**
 * Verifies the Babel transformer records explicit evidence for files that
 * bypass the ttsc pass.
 *
 * 1. Run a JavaScript delivery inside the production evidence context.
 * 2. Assert the upstream receives the unchanged source.
 * 3. Assert the call slot holds explicit version-one empty evidence.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the authored transformer for a JavaScript file inside production runWithTransformEvidence and asserts the upstream echo plus explicit empty evidence.
 * @evidence contracts/testing.md#independent-expectations The unchanged source forwarding and authored empty evidence value define the expectations.
 * @evidence contracts/testing.md#distinguishing-cases A pass-through JavaScript delivery contrasts with transformed TypeScript evidence owned by the cross-restart cache regression.
 * @evidence contracts/testing.md#execution-ownership Unit layer: calls the authored transformer and evidence context in-process with a fake CommonJS upstream; no native compile or Metro host starts.
 */
export const test_transformer_records_evidence_for_passthrough_files =
  async () => {
    await assertTransformerRecordsEvidenceForPassthroughFiles();
  };
