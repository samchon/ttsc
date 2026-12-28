import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the loader reads the manifest above a lasting folder once, and asks
 * again above a temporary one.
 *
 * Each of the hundreds of modules that a test worker loads needs the type of
 * its package. A case may add a manifest to its own folder at any time, so an
 * answer kept for that folder would be wrong.
 *
 * 1. Ask for a folder two levels below the manifest, then for it and a sibling
 *    again, and require each lasting folder to be read once.
 * 2. Ask for a temporary folder, add a manifest there, and require the new type.
 *
 * @evidence contracts/testing.md#behavioral-verification The repository's own createPackageTypes answers; the case supplies its reader of manifests and records each folder it is asked for.
 * @evidence contracts/testing.md#independent-expectations The folders read follow from the authored tree, and the types are literals.
 * @evidence contracts/testing.md#distinguishing-cases A first and a repeated question, a sibling below known folders, and a lasting and a temporary folder differ.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over folder names; no module is loaded, no file is read and no process starts.
 */
export async function test_typescript_loader_reads_a_lasting_manifest_once(): Promise<void> {
  const { createPackageTypes } = (await import(
    pathToFileURL(
      path.join(TestProject.WORKSPACE_ROOT, "config", "typescript-loader.mjs"),
    ).href
  )) as ILoader;

  const at = (...names: string[]): string => path.resolve("package", ...names);
  const manifests = new Map<string, { type: string }>([
    [at(), { type: "module" }],
  ]);
  const read: string[] = [];
  const typeOf = createPackageTypes(
    (directory) => directory.startsWith(at("src")),
    (directory) => {
      read.push(directory);
      return manifests.get(directory);
    },
  );
  assert.equal(typeOf(at("src", "a")), "module");
  assert.deepEqual(read.splice(0), [at("src", "a"), at("src"), at()]);
  assert.equal(typeOf(at("src", "a")), "module");
  assert.equal(typeOf(at("src", "b")), "module");
  assert.deepEqual(read.splice(0), [at("src", "b")]);

  assert.equal(typeOf(at("fixture")), "module");
  manifests.set(at("fixture"), { type: "commonjs" });
  assert.equal(typeOf(at("fixture")), "commonjs");
}

interface ILoader {
  createPackageTypes(
    isLasting: (directory: string) => boolean,
    read: (directory: string) => { type?: string } | undefined,
  ): (directory: string) => string | undefined;
}
