import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { HostInputObservationPhase } from "../../../../../packages/ttsc/src/plugin/internal/load/HostInputObservationPhase";
import { PluginDescriptorEvaluationCache } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginDescriptorEvaluationCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies two factory contexts cannot exchange evaluations even when the
 * factory reads the same files in both.
 *
 * 1. Record two results over a shared descriptor and confirm both hits.
 * 2. Exchange their records and require misses without observing inputs.
 * 3. Restore one context and then damage only its returned descriptor.
 *
 * @evidence contracts/testing.md#behavioral-verification Uses the production locator, writer and reader and inspects the observations returned to the caller.
 * @evidence contracts/testing.md#independent-expectations Each authored context determines the result name. The source bytes and their native path supply the same proof for both.
 * @evidence contracts/testing.md#distinguishing-cases Intact records are accepted only at their own addresses. A same-address result edit also fails before input observation.
 * @evidence contracts/testing.md#execution-ownership A private descriptor and runtime are regular files. This unit supplies the evaluations without running a host.
 */
export function test_plugin_descriptor_refuses_displaced_factory_contexts(): void {
  const bytes = "module.exports = ({ name }) => ({ name })";
  const root = TestProject.physicalPath(
    TestProject.createProject({ "factory.cjs": bytes, runtime: "node" }),
  );
  const request = path.join(root, "factory.cjs");
  const hash = crypto.createHash("sha256").update(bytes).digest("hex");
  const factory = (name: string) => {
    const file = PluginDescriptorEvaluationCache.locate({
      cacheDir: path.join(root, "cache"),
      context: { name },
      cwd: root,
      env: {},
      projectRoot: root,
      request,
      runtime: path.join(root, "runtime"),
      version: "1.0.0",
    });
    assert.ok(file);
    const evaluation = {
      descriptor: { name, hostInputHashes: {} },
      hostInputHashes: { [request]: hash },
      hostInputRealpaths: { [request]: fs.realpathSync.native(request) },
      inputs: [request],
      observationsComplete: true,
    };
    const write = () => PluginDescriptorEvaluationCache.write(file, evaluation);
    write();
    assert.deepEqual(PluginDescriptorEvaluationCache.read(file), evaluation);
    return { evaluation, file, write };
  };
  const a = factory("alpha");
  const b = factory("bravo");
  assert.notEqual(a.file, b.file);
  const original = fs.readFileSync(a.file);
  fs.copyFileSync(b.file, a.file);
  fs.writeFileSync(b.file, original);
  const observed = HostInputObservationPhase.create();
  const reject = (file: string): void => {
    assert.equal(
      PluginDescriptorEvaluationCache.read(file, observed),
      null,
      "descriptor record belongs to another factory context",
    );
    assert.equal(observed.hashes.size, 0);
    assert.equal(observed.realpaths.size, 0);
  };
  reject(a.file);
  reject(b.file);
  b.write();
  assert.deepEqual(PluginDescriptorEvaluationCache.read(b.file), b.evaluation);
  reject(a.file);
  const damaged = JSON.parse(fs.readFileSync(b.file, "utf8"));
  damaged.descriptor.name = "other";
  fs.writeFileSync(b.file, JSON.stringify(damaged));
  reject(b.file);
}
