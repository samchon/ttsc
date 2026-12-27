import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DependencyBuildGeneration } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildGeneration";
import { readDependencyCache } from "../../../../../packages/ttsc/src/launcher/internal/runtime/readDependencyCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a rewrite during a root build leaves the previous marker in place.
 *
 * A root selected by its old bytes can change while another process holds the
 * build lock. The compiler can then see different bytes (#3497).
 *
 * 1. Publish an ordinary completed generation and prepare a second one.
 * 2. Change or remove the selected source before replacing the marker.
 * 3. Require the original hit and no staging file after each refusal.
 * 4. Publish a stable root and read its new generation.
 *
 * @evidence contracts/testing.md#behavioral-verification Native generation folders, the actual writer and the completion reader expose publication and cleanup through their files.
 * @evidence contracts/testing.md#independent-expectations Two authored directory names determine the expected hit. The initial directory listing defines the unchanged population after refusal.
 * @evidence contracts/testing.md#distinguishing-cases Same-length content, lost input and an unchanged successful publication exercise both admission outcomes without assuming a clock tick.
 * @evidence contracts/testing.md#execution-ownership The unit owns a temporary filesystem tree and never launches a compiler, worker or process.
 */
export function test_runtime_root_source_checks_bytes_before_publication(): void {
  const root = fs.realpathSync.native(TestProject.tmpdir("ttsx-root-write-"));
  const file = path.join(root, "run.ts");
  const marker = path.join(root, "entry.json");
  const prepare = (generation: string) => {
    const output = path.join(root, `gen-${generation}`, "run.js");
    fs.mkdirSync(path.dirname(output));
    fs.writeFileSync(output, "export {};");
    return {
      generation,
      rootDir: root,
      outputs: ["run.js"],
      moduleOptions: {},
      emittedSources: { [output]: [file] },
    };
  };
  const previous = prepare("a".repeat(32));
  const next = prepare("b".repeat(32));
  fs.writeFileSync(file, "let x = 1;");
  DependencyBuildGeneration.publish(marker, previous);
  const before = fs.readdirSync(root).sort();
  const read = () => readDependencyCache(root, marker)?.emitDir;
  const first = path.join(root, `gen-${previous.generation}`);
  assert.equal(read(), first);

  for (const remove of [false, true]) {
    const input = DependencyBuildGeneration.captureRoot(file);
    if (remove) fs.unlinkSync(file);
    else fs.writeFileSync(file, "let x = 2;");
    assert.throws(
      () => DependencyBuildGeneration.publish(marker, next, input),
      /source changed during build/,
      "changed root replaced the previous marker",
    );
    fs.writeFileSync(file, "let x = 1;");
    assert.equal(read(), first);
    assert.deepEqual(fs.readdirSync(root).sort(), before);
    assert.equal(input.held(), false);
  }

  const stable = DependencyBuildGeneration.captureRoot(file);
  DependencyBuildGeneration.publish(marker, next, stable);
  assert.equal(read(), path.join(root, `gen-${next.generation}`));
}
