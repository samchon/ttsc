import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { selectExternalInputPaths } from "../../../../../packages/unplugin/src/core/transform/envelope/selectExternalInputPaths";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";
import { captureUniversalHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/captureUniversalHostInputValidation";
import { matchesCompleteInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCompleteInputSnapshot";
import { notifyWatchInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyWatchInputs";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the generated config of a compile joins neither the recorded inputs
 * nor the watched files, also where the compiler names it through a link.
 *
 * The config is deleted as soon as the compile ends. A list that kept it would
 * find it missing on the next delivery and compile the project again.
 *
 * 1. Record a generation whose graph names the generated config by two spellings.
 * 2. Assert the recorded and the watched list hold the project's own inputs only.
 * 3. Delete the generated config, and assert both lists and the proof stand.
 * 4. Edit a real descriptor, and assert the proof falls.
 *
 * @evidence contracts/testing.md#behavioral-verification The selector, both captures, the handoff to the host and the complete proof run over real files.
 * @evidence contracts/testing.md#independent-expectations The test wrote both configs, so it knows which one is temporary. Node hashes the bytes apart from the product.
 * @evidence contracts/testing.md#distinguishing-cases The physical name of the generated config beside one through a link, and its removal against an edit of a real input.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary folders and an authored envelope. No compiler and no watcher runs.
 */
export function test_a_scratch_config_joins_no_recorded_list(): void {
  const root = fs.realpathSync.native(
    TestProject.createProject({
      "tsconfig.json": '{"include":["src"]}',
      "package.json": '{"private":true}',
      "plugin.cjs": "module.exports = () => {};\n",
      "src/main.ts": "export const main = 1;\n",
      "node_modules/dep/index.d.ts": "export declare const dep: number;\n",
    }),
  );
  const scratch = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-scratch-exclusion-unit-"),
  );
  // A name of its own answers the directory's case policy without a process.
  fs.writeFileSync(path.join(scratch, "kept.txt"), "");
  const temporary = path.join(scratch, "tsconfig.json");
  const alias = path.join(
    TestProject.tmpdir("ttsc-scratch-exclusion-alias-"),
    "scratch",
  );
  fs.symlinkSync(
    scratch,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  fs.writeFileSync(temporary, '{"compilerOptions":{"removeComments":true}}');
  const aliased = path.join(alias, "tsconfig.json");
  const config = path.join(root, "tsconfig.json");
  const main = path.join(root, "src", "main.ts");
  const type = path.join(root, "node_modules", "dep", "index.d.ts");
  const hosts = [
    config,
    path.join(root, "package.json"),
    path.join(root, "plugin.cjs"),
  ];
  const named = [...hosts, type, temporary, aliased];
  const hash = (input: string): string =>
    crypto.createHash("sha256").update(fs.readFileSync(input)).digest("hex");
  const hashes = (inputs: string[]): Record<string, string> =>
    Object.fromEntries(inputs.map((input) => [input, hash(input)]));
  const realpaths = (inputs: string[]): Record<string, string> =>
    Object.fromEntries(
      inputs.map((input) => [input, fs.realpathSync.native(input)]),
    );
  const result: ITtscCompilerTransformation.ISuccess = {
    type: "success",
    typescript: { "src/main.ts": "export const main = 2;\n" },
    hostInputs: hosts,
    hostInputHashes: hashes(hosts),
    hostInputRealpaths: realpaths(hosts),
    graph: {
      edges: { "src/main.ts": [type] },
      globals: [],
      configs: [config, temporary, aliased],
      inputHashes: hashes(named),
      inputRealpaths: realpaths(named),
    },
  };
  const cached: TtscCachedProjectTransform = {
    authority: GenerationAuthority.INCOMPLETE,
    projectRoot: root,
    tsconfig: config,
    result,
    membershipPolicy: readProjectMembershipPolicy(config),
    inputHashes: {},
    scratchDirectory: scratch,
    temporaryTsconfig: temporary,
  };
  try {
    assert.equal(
      fs.realpathSync.native(aliased),
      temporary,
      "both spellings name one file",
    );
    const snapshot = collectProjectInputSnapshot(
      root,
      envelopeDerivation(cached).identityContext,
      DEFAULT_FILESYSTEM_OPERATIONS,
      undefined,
      { policy: cached.membershipPolicy },
    );
    assert.equal(snapshot.complete, true);
    cached.inputHashes = snapshot.hashes;
    cached.projectDirectories = snapshot.projectDirectories;
    cached.authority = GenerationAuthority.REUSABLE;
    const select = (): string[] =>
      selectExternalInputPaths({
        projectRoot: root,
        result,
        membershipPolicy: cached.membershipPolicy,
        scratchDirectory: scratch,
        temporaryTsconfig: temporary,
      });
    const expected = [...hosts, type].sort();
    const selected = select();
    assert.deepEqual(selected, expected, "the recorded inputs");
    const external = captureExternalInputSnapshot(cached, selected, undefined);
    assert.equal(external.complete, true);
    assert.deepEqual(external.failures.entries, []);
    cached.externalInputPaths = selected;
    cached.externalInputHashes = external.hashes;
    cached.externalInputRealpaths = external.realpaths;
    cached.externalInputObservations = external.observations;
    cached.externalInputSignatures = external.signatures;
    const universal = captureUniversalHostInputValidation(cached, main, {});
    assert.ok(universal.validation);
    assert.deepEqual(universal.failures.entries, []);
    cached.hostInputValidation = universal.validation;
    const handoff = (): string[] => {
      const watched: string[] = [];
      notifyWatchInputs(
        { addWatchFile: (input) => watched.push(input) },
        cached,
        main,
        {
          consulted: [config],
          filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
          tsconfig: config,
        },
      );
      return watched.sort();
    };
    assert.deepEqual(handoff(), expected, "the watched files");
    assert.equal(matchesCompleteInputSnapshot(cached), true);

    fs.unlinkSync(temporary);
    assert.deepEqual(select(), expected, "the recorded inputs afterwards");
    assert.deepEqual(handoff(), expected, "the watched files afterwards");
    assert.equal(
      matchesCompleteInputSnapshot(cached),
      true,
      "the removal of the generated config costs no compile",
    );

    fs.appendFileSync(path.join(root, "plugin.cjs"), "// edited\n");
    assert.equal(
      matchesCompleteInputSnapshot(cached),
      false,
      "an edit of a real input is still seen",
    );
  } finally {
    fs.unlinkSync(alias);
    fs.rmSync(temporary, { force: true });
  }
}
