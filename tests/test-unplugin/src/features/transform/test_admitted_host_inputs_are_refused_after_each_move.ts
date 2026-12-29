import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resultFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/resultFilesystem";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { derivationIdentity } from "../../../../../packages/unplugin/src/core/transform/envelope/derivationIdentity";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { MISSING_INPUT_STATE } from "../../../../../packages/unplugin/src/core/transform/validation/MISSING_INPUT_STATE";
import type { TtscHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/TtscHostInputValidation";
import { captureUniversalHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/captureUniversalHostInputValidation";
import { matchesUniversalHostInputs } from "../../../../../packages/unplugin/src/core/transform/validation/matchesUniversalHostInputs";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an admitted set of host inputs answers for a later delivery only
 * while the disk still shows what was admitted.
 *
 * The set stands for inputs that nobody reads again. An input that moved, or
 * that can no longer be looked at, has to end that.
 *
 * 1. Admit a file, a path below a file, an absent name and a dangling link.
 * 2. Compare each set at once and require that it holds.
 * 3. Move one fact of each set and require a refusal.
 *
 * @evidence contracts/testing.md#behavioral-verification matchesUniversalHostInputs replays sets that captureUniversalHostInputValidation admitted.
 * @evidence contracts/testing.md#independent-expectations Writing the file, creating the name, removing the link and refusing to look are changes that the unit makes itself.
 * @evidence contracts/testing.md#distinguishing-cases Every set is compared before and after its change. A directory that is gone keeps the names below it absent, but one that cannot be read does not.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. A dangling link needs a privilege on Windows, so the file operations describe one.
 */
export function test_admitted_host_inputs_are_refused_after_each_move(): void {
  const ledger = new TestFailureLedger();
  const digestOf = (text: string) =>
    createHash("sha256").update(text).digest("hex");
  const refused = () =>
    Object.assign(new Error("refused"), { code: "EACCES" as const });
  const absent = () =>
    Object.assign(new Error("absent"), { code: "ENOENT" as const });
  const admit = (props: {
    /** The admitted input below the project root. */
    name: string;
    /** Its recorded content, or `null` for a path that shows none. */
    text: string | null;
    operations?: (root: string) => Partial<TtscTransformFilesystemOperations>;
  }): {
    root: string;
    input: string;
    cached: TtscCachedProjectTransform;
    validation: TtscHostInputValidation;
  } => {
    const root = TestProject.physicalPath(
      TestProject.createProject({
        "src/main.ts": "export {};\n",
        "input.json": "{}\n",
        "folder/.keep": "",
        "tsconfig.json": "{}\n",
      }),
    );
    const input = path.join(root, props.name);
    const digest = props.text === null ? null : digestOf(props.text);
    const result: ITtscCompilerTransformation.ISuccess = {
      type: "success",
      typescript: {},
      hostInputs: [input],
      hostInputHashes: { [input]: digest },
      hostInputRealpaths: { [input]: digest === null ? null : input },
    };
    TRANSFORM_RESULT_FILESYSTEM.set(
      result,
      transformFilesystem(
        createTtscTransformCache({
          caseSensitive: () => true,
          ...props.operations?.(root),
        }),
      ),
    );
    const cached: TtscCachedProjectTransform = {
      authority: GenerationAuthority.INCOMPLETE,
      externalInputHashes: {
        [derivationIdentity(
          envelopeDerivation({ projectRoot: root, result }),
          input,
        )]: digest ?? MISSING_INPUT_STATE,
      },
      inputHashes: {},
      membershipPolicy: PERMISSIVE_PROJECT_MEMBERSHIP_POLICY,
      projectRoot: root,
      result,
      tsconfig: path.join(root, "tsconfig.json"),
    };
    const { failures, validation } = captureUniversalHostInputValidation(
      cached,
      path.join(root, "src", "main.ts"),
      {},
    );
    assert.deepEqual(failures.entries, []);
    assert.equal(matchesUniversalHostInputs(cached, validation!), true);
    return { root, input, cached, validation: validation! };
  };

  /** The same generation after a compile that reported something more. */
  const report = (
    cached: TtscCachedProjectTransform,
    more: Partial<ITtscCompilerTransformation.ISuccess>,
  ): TtscCachedProjectTransform => {
    const result = {
      ...(cached.result as ITtscCompilerTransformation.ISuccess),
      ...more,
    };
    TRANSFORM_RESULT_FILESYSTEM.set(result, resultFilesystem(cached.result));
    return { ...cached, result };
  };

  ledger.row("a file with another content", () => {
    const set = admit({ name: "input.json", text: "{}\n" });
    fs.writeFileSync(set.input, '{"moved":true}\n');
    assert.equal(matchesUniversalHostInputs(set.cached, set.validation), false);
  });
  ledger.row("a blocker that was written again", () => {
    const set = admit({ name: "input.json/child.json", text: null });
    fs.writeFileSync(path.join(set.root, "input.json"), "another blocker\n");
    assert.equal(matchesUniversalHostInputs(set.cached, set.validation), false);
  });
  ledger.row("an absent name that appeared", () => {
    const set = admit({ name: "folder/absent.json", text: null });
    fs.writeFileSync(set.input, "{}\n");
    assert.equal(matchesUniversalHostInputs(set.cached, set.validation), false);
  });
  ledger.row("an absent name whose directory is gone", () => {
    const set = admit({ name: "folder/absent.json", text: null });
    fs.rmSync(path.join(set.root, "folder"), { recursive: true });
    assert.equal(matchesUniversalHostInputs(set.cached, set.validation), true);
  });
  for (const unreadable of ["folder", "folder/absent.json"])
    ledger.row(`${unreadable} cannot be looked at`, () => {
      let closed = false;
      const set = admit({
        name: "folder/absent.json",
        text: null,
        operations: (root) => ({
          stat: (file) => {
            if (closed && file === path.join(root, unreadable)) throw refused();
            return fs.statSync(file);
          },
        }),
      });
      closed = true;
      assert.equal(
        matchesUniversalHostInputs(set.cached, set.validation),
        false,
      );
    });
  ledger.row("a dangling link that was removed", () => {
    let linked = true;
    const set = admit({
      name: "link.json",
      text: null,
      operations: (root) => {
        const link = path.join(root, "link.json");
        return {
          lstat: (file) => {
            if (file !== link) return fs.lstatSync(file, { bigint: true });
            if (!linked) throw absent();
            const stats = fs.lstatSync(path.join(root, "input.json"), {
              bigint: true,
            });
            stats.isSymbolicLink = () => true;
            stats.isFile = () => false;
            return stats;
          },
        };
      },
    });
    linked = false;
    assert.equal(matchesUniversalHostInputs(set.cached, set.validation), false);
  });
  ledger.row("a predicate whose digest does not hold", () => {
    const set = admit({ name: "input.json", text: "{}\n" });
    const cached = report(set.cached, {
      graph: {
        edges: {},
        globals: [],
        configs: [],
        inputObservations: {
          "input.json": {
            nativePredicates: [
              {
                version: 1,
                kind: "file",
                digest: digestOf("another content"),
                identityStable: true,
                realpath: set.input,
                scope: "cache",
              },
            ],
          },
        },
      },
    });
    assert.equal(matchesUniversalHostInputs(cached, set.validation), false);
  });
  ledger.row("a workspace input that appeared", () => {
    const set = admit({ name: "input.json", text: "{}\n" });
    const appeared = path.join(set.root, "go.work");
    const cached = report(set.cached, {
      workspaceInputs: { [set.root]: { entries: [[appeared, "missing"]] } },
    });
    assert.equal(matchesUniversalHostInputs(cached, set.validation), true);
    fs.writeFileSync(appeared, "go 1.27\n");
    assert.equal(matchesUniversalHostInputs(cached, set.validation), false);
  });
  ledger.row("a compile that ended in an exception", () => {
    const set = admit({ name: "input.json", text: "{}\n" });
    assert.equal(
      matchesUniversalHostInputs(
        { ...set.cached, result: { type: "exception", error: "stopped" } },
        set.validation,
      ),
      false,
    );
  });
  ledger.throwIfFailed("an admitted host input outlived its change");
}
