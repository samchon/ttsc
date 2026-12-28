import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { PluginDescriptorInputObserver } from "../../../../../packages/ttsc/src/launcher/internal/runtime/PluginDescriptorInputObserver";
import { HostInputObservationPhase } from "../../../../../packages/ttsc/src/plugin/internal/load/HostInputObservationPhase";
import { PluginDescriptorEvaluationCache } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginDescriptorEvaluationCache";
import { hashHostInputPaths } from "../../../../../packages/ttsc/src/plugin/internal/load/hashHostInputPaths";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a directory proof never admits a file with the marker bytes.
 * The two states keep the same physical name and public digest (#3343).
 *
 * 1. Keep the directory through runtime replay and descriptor evaluation.
 * 2. Replace it with the marker file and refuse reuse and publication.
 * 3. Check individual, grouped and linked reads and restore the directory.
 *
 * @evidence contracts/testing.md#behavioral-verification The runtime proof, descriptor cache and observation phase read the same native candidate.
 * @evidence contracts/testing.md#independent-expectations The public marker comes from its documented literal. A regular file cannot supply a directory or absence proof.
 * @evidence contracts/testing.md#distinguishing-cases A graph-free result isolates host replay. A descriptor-only claim lacks a physical witness. Six files exercise the dense read plan where the host permits it.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc unit uses a temporary project and never starts a compiler or descriptor process.
 */
export function test_host_input_directory_kind(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("host-kind-"));
  const input = path.join(root, "candidate");
  const marker = "ttsc:host-input:directory\0";
  const hash = createHash("sha256").update(marker).digest("hex");
  const hostInputHashes = { [input]: hash };
  const hostInputRealpaths = { [input]: input };
  const holds = (): boolean =>
    RuntimeInputProof.holds(
      {
        status: 0,
        diagnostics: [],
        stdout: "",
        stderr: "",
        hostInputs: [input],
        hostInputHashes,
        hostInputRealpaths,
      },
      root,
      path.join(root, "emit"),
      {},
    );
  const record = path.join(root, "record.json");
  const evaluation: PluginDescriptorEvaluationCache.IEvaluation = {
    descriptor: { hostInputHashes: {} },
    hostInputHashes,
    hostInputRealpaths,
    inputs: [input],
    observationsComplete: true,
  };
  fs.mkdirSync(input);
  assert.equal(holds(), true);
  PluginDescriptorEvaluationCache.write(record, evaluation);
  assert.ok(PluginDescriptorEvaluationCache.read(record));
  fs.rmdirSync(input);
  fs.writeFileSync(input, marker);
  assert.equal(holds(), false, "a marker file proved a runtime directory");
  assert.equal(PluginDescriptorEvaluationCache.read(record), null);
  const refused = path.join(root, "refused.json");
  PluginDescriptorEvaluationCache.write(refused, evaluation);
  assert.equal(fs.existsSync(refused), false);
  PluginDescriptorEvaluationCache.write(refused, {
    ...evaluation,
    descriptor: { hostInputs: [input], hostInputHashes },
    inputs: [],
    hostInputHashes: {},
    hostInputRealpaths: {},
  });
  assert.equal(fs.existsSync(refused), false);
  const [line] = PluginDescriptorInputObserver.observe({ resolved: input });
  assert.equal(JSON.parse(line!).unstable, true);
  const files = [input];
  for (let i = 0; i < 5; ++i) {
    const sibling = path.join(root, String(i));
    fs.writeFileSync(sibling, "ordinary");
    files.push(sibling);
  }
  const phase = HostInputObservationPhase.create();
  const hashes = hashHostInputPaths(files, phase);
  assert.equal(Object.hasOwn(hashes, input), false);
  assert.equal(Object.keys(hashes).length, 5);
  assert.deepEqual(hashHostInputPaths([input], phase), {});
  assert.deepEqual(hashHostInputPaths([input]), {});
  if (process.platform !== "win32") {
    const link = path.join(root, "link");
    fs.symlinkSync(input, link);
    assert.deepEqual(hashHostInputPaths([link]), {});
  }
  fs.unlinkSync(input);
  assert.deepEqual(hashHostInputPaths([input]), { [input]: null });
  assert.equal(HostInputObservationPhase.acceptsKind(input, hash), false);
  fs.mkdirSync(input);
  assert.equal(holds(), true);
  assert.ok(PluginDescriptorEvaluationCache.read(record));
}
