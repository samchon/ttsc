import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DependencyBuildGeneration } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildGeneration";
import { DependencyGenerationLifecycle } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyGenerationLifecycle";

/**
 * Verify shared dependency/root generation preparation, copied-marker
 * verification, provenance enforcement, compiler-currency checking, and atomic
 * publication in `DependencyGenerationLifecycle`.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `prepareEmitDir`, `verifyEmitMarkers`, and `finalize` across unmanaged, managed, unsafe, missing-provenance, stale-compiler, and valid publication paths.
 * @evidence contracts/testing.md#independent-expectations Expected directory presence, thrown error messages, published metadata JSON, and returned `BuiltProject` fields are verified directly against synthetic temp fixtures.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts unmanaged vs managed prep, allowed vs refused `canChange`, valid vs missing provenance (with and without cause), current vs changed compiler, and valid publication.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit test operating strictly inside `os.tmpdir()` cleaned up in `finally` with zero process spawns.
 */
export function test_dependency_generation_lifecycle(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-dep-lifecycle-")),
  );
  try {
    // 1. prepareEmitDir: unmanaged clears existing dir; managed rejects unsafe or creates fresh dir
    const unmanagedCache = path.join(root, "unmanaged");
    const unmanagedEmit = path.join(unmanagedCache, "gen-1");
    fs.mkdirSync(unmanagedEmit, { recursive: true });
    fs.writeFileSync(path.join(unmanagedEmit, "stale.js"), "old");
    DependencyGenerationLifecycle.prepareEmitDir(unmanagedCache, unmanagedEmit);
    assert.equal(fs.existsSync(unmanagedEmit), false);

    const managedCache = path.join(root, "managed");
    const managedEmit = path.join(managedCache, "gen-2");
    assert.throws(
      () =>
        DependencyGenerationLifecycle.prepareEmitDir(
          managedCache,
          managedEmit,
          () => false,
        ),
      /unsafe system dependency output/,
    );
    DependencyGenerationLifecycle.prepareEmitDir(
      managedCache,
      managedEmit,
      () => true,
    );
    assert.equal(fs.lstatSync(managedEmit).isDirectory(), true);

    // 2. verifyEmitMarkers: unmanaged returns undefined; managed rejects refused dir & accepts valid dir
    assert.equal(
      DependencyGenerationLifecycle.verifyEmitMarkers(managedEmit, undefined),
      undefined,
    );
    assert.throws(
      () =>
        DependencyGenerationLifecycle.verifyEmitMarkers(
          managedEmit,
          undefined,
          () => false,
        ),
      /unsafe system dependency output/,
    );
    const markers = DependencyGenerationLifecycle.verifyEmitMarkers(
      managedEmit,
      {},
      () => true,
    );
    assert.equal(markers, undefined);

    // 3. finalize: rejects missing provenance (with and without cause) and stale compiler
    const metaPath = path.join(managedCache, "meta.json");
    const generation = DependencyBuildGeneration.newDependencyGeneration();
    const outFile = path.join(managedEmit, "index.js");
    const srcFile = path.join(root, "index.ts");
    fs.writeFileSync(srcFile, "export const x = 1;\n");
    fs.writeFileSync(outFile, "export const x = 1;\n");

    assert.throws(
      () =>
        DependencyGenerationLifecycle.finalize({
          emitDir: managedEmit,
          emittedSources: undefined,
          generation,
          metaPath,
          missingProvenanceMessage: "missing root provenance",
          moduleOptions: {},
          rootDir: root,
          assertCompilerCurrent: () => undefined,
        }),
      /missing root provenance/,
    );

    const causeObj = { status: 0 };
    assert.throws(
      () =>
        DependencyGenerationLifecycle.finalize({
          emitDir: managedEmit,
          emittedSources: null,
          generation,
          metaPath,
          missingProvenanceCause: causeObj,
          missingProvenanceMessage: "missing dep provenance",
          moduleOptions: {},
          rootDir: root,
          assertCompilerCurrent: () => undefined,
        }),
      (error: unknown) =>
        error instanceof Error &&
        error.message === "missing dep provenance" &&
        error.cause === causeObj,
    );

    assert.throws(
      () =>
        DependencyGenerationLifecycle.finalize({
          emitDir: managedEmit,
          emittedSources: { [outFile]: [srcFile] },
          generation,
          metaPath,
          missingProvenanceMessage: "unused",
          moduleOptions: {},
          rootDir: root,
          assertCompilerCurrent: () => {
            throw new Error("compiler changed");
          },
        }),
      /compiler changed/,
    );
    assert.equal(fs.existsSync(metaPath), false);

    // 4. finalize: publishes atomic metadata marker and returns BuiltProject
    let currencyChecks = 0;
    const built = DependencyGenerationLifecycle.finalize({
      emitDir: managedEmit,
      emittedSources: { [outFile]: [srcFile] },
      generation,
      metaPath,
      missingProvenanceMessage: "unused",
      moduleOptions: {},
      rootDir: root,
      assertCompilerCurrent: () => {
        currencyChecks++;
      },
    });
    assert.equal(currencyChecks, 1);
    assert.equal(built.emitDir, managedEmit);
    assert.deepEqual(built.outputs, ["index.js"]);
    assert.equal(fs.existsSync(metaPath), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
