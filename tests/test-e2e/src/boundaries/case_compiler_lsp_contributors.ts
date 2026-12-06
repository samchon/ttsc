import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { prepareEvidenceDependencies } from "../../../utils/src/evidence/prepareEvidenceDependencies";
import { prepareNativeWatchProject } from "../batch/prepareNativeWatchProject";
import { test_e2e_lsp_batch } from "../features/test_e2e_lsp_batch";

/**
 * Verifies real native LSP contributions and terminal selection in one fixture.
 *
 * 1. Stage the original editor, Evidence and two selection islands.
 * 2. Run the editor and native selection assertions over the staged producers.
 * 3. Join their results before releasing the staged inputs.
 *
 * @evidence contracts/testing.md#behavioral-verification The existing editor body drives initialize, editor queries, lint and Evidence publications, workspace edits, raw formatter responses and execution of a returned await edit. The existing selection bodies check visible argv precedence, manifest dispatch, native restart notifications and terminal statuses.
 * @evidence contracts/testing.md#independent-expectations Original literal rule messages, byte/range expectations, A and B configurations, and actual process outcomes remain in their owning assertions. The compact preparation uses authored inputs and real package links.
 * @evidence contracts/testing.md#distinguishing-cases One ordinary editor lifetime owns saved, dirty, recovered and closed results. Distinct immutable startup arguments and terminal transitions retain their original native lifetimes.
 * @evidence contracts/testing.md#execution-ownership The Linux arm64 compatibility entry awaits the named compiler.lsp.contributors receipt. Its workspace 7.0 producer is distinct from the packed compiler.lsp.transport receipt.
 * @evidence contracts/e2e.md#necessary-boundary The actual editor stream, workspace Go plugin generation and child command execution must agree. Direct completion, formatter, lint and selection units cannot certify native dispatch or retirement.
 * @evidence contracts/e2e.md#shared-execution One dependency and object-cache preparation serves the editor and every selection. The source-mutating selection uses its own editable lint package. Unrelated runtime, adapter, Metro and package-install preparations are outside this fixture.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Authored editor, argv and terminal selector inputs occupy disjoint directories. Only the selector mutates its copied producer. The carried session owners join before restoring inputs and retain uncertain roots. TestProject owns normal cleanup of the allocation.
 * @evidence contracts/e2e.md#preserved-coverage Runs the full editor and terminal protocol assertions under compiler.lsp.contributors on Linux arm64. The packed ordinary editor and native process cases retain separate roles under compiler.lsp.transport.
 */
export async function case_compiler_lsp_contributors(): Promise<void> {
  const allocatedRoot = TestProject.tmpdir("ttsc-lsp-contributors-");
  const owner = TestProject.physicalPath(allocatedRoot);
  const root = path.join(owner, "project");
  const cache = path.join(owner, "cache");
  const lspEditorRoot = path.join(root, "tools/lsp-editor");
  const selection = path.join(root, "tools/lsp-selection");
  const fixture = path.join(import.meta.dirname, "../../fixtures/shared");
  fs.mkdirSync(path.join(lspEditorRoot, "src"), { recursive: true });
  fs.mkdirSync(cache);
  for (const directory of ["docs", "native-errors", "src/type-population"])
    fs.cpSync(
      path.join(fixture, directory),
      path.join(lspEditorRoot, directory),
      {
        recursive: true,
      },
    );
  for (const file of ["lint.config.cjs", "src/contract.ts", "src/console.d.ts"])
    fs.copyFileSync(path.join(fixture, file), path.join(lspEditorRoot, file));
  for (const name of ["lsp-selection", "lsp-launch-authority"])
    fs.cpSync(
      path.join(fixture, "tools", name),
      path.join(root, "tools", name),
      {
        recursive: true,
      },
    );
  const modules = path.join(root, "node_modules");
  prepareEvidenceDependencies(modules, "snapshot");
  fs.symlinkSync(modules, path.join(lspEditorRoot, "node_modules"), "junction");
  prepareNativeWatchProject(root, selection);
  const config = JSON.parse(
    fs.readFileSync(path.join(fixture, "tsconfig.json"), "utf8"),
  );
  const editorLint = config.compilerOptions.plugins.find(
    (entry: { transform?: string }) => entry.transform === "@ttsc/lint",
  );
  assert.ok(editorLint, "the authored editor config must select lint");
  config.compilerOptions.plugins = [editorLint];
  fs.writeFileSync(
    path.join(lspEditorRoot, "tsconfig.json"),
    JSON.stringify(config),
  );
  fs.writeFileSync(
    path.join(lspEditorRoot, "package.json"),
    JSON.stringify({
      name: "ttsc-editor-boundary-corpus",
      private: true,
      type: "commonjs",
    }),
  );
  await test_e2e_lsp_batch({
    allocatedRoot,
    root,
    lspEditorRoot,
    cache,
    retain: (reason) =>
      TestProject.retainTemporaryDirectory(allocatedRoot, reason),
  });
}
