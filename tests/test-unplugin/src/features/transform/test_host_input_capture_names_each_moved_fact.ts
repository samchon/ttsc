import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { derivationIdentity } from "../../../../../packages/unplugin/src/core/transform/envelope/derivationIdentity";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { MISSING_INPUT_STATE } from "../../../../../packages/unplugin/src/core/transform/validation/MISSING_INPUT_STATE";
import { captureUniversalHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/captureUniversalHostInputValidation";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a host input is admitted only while every fact its producer recorded
 * still holds, and that a refusal names the fact and the path.
 *
 * The admitted manifest replaces reading each input on every delivery. One fact
 * accepted without its proof would be served until the process ends.
 *
 * 1. Record one input with its content, target and snapshot, and admit it.
 * 2. Move or withhold one fact at a time and compare the named refusals.
 * 3. Record a path below a regular file and compare the entry of its blocker.
 *
 * @evidence contracts/testing.md#behavioral-verification captureUniversalHostInputValidation judges authored producer records against a real project directory.
 * @evidence contracts/testing.md#independent-expectations The authored difference decides each refusal. A path below a regular file cannot exist on any system.
 * @evidence contracts/testing.md#distinguishing-cases The first row admits the same record that every later row changes in one place, so a refusal can come only from that change.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. File operations are the real ones, except for the reading that a row moves. No compiler starts.
 */
export function test_host_input_capture_names_each_moved_fact(): void {
  const ledger = new TestFailureLedger();
  const text = "{}\n";
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "src/main.ts": "export {};\n",
      "input.json": text,
      "tsconfig.json": "{}\n",
    }),
  );
  const input = path.join(root, "input.json");
  const below = path.join(input, "child.json");
  const digest = createHash("sha256").update(text).digest("hex");
  const capture = (props: {
    result?: Partial<ITtscCompilerTransformation.ISuccess>;
    operations?: Partial<TtscTransformFilesystemOperations>;
    recorded?: Record<string, string>;
    environment?: NodeJS.ProcessEnv;
  }) => {
    const result: ITtscCompilerTransformation.ISuccess = {
      type: "success",
      typescript: {},
      hostInputs: [input],
      hostInputHashes: { [input]: digest },
      hostInputRealpaths: { [input]: input },
      ...props.result,
    };
    TRANSFORM_RESULT_FILESYSTEM.set(
      result,
      transformFilesystem(createTtscTransformCache(props.operations)),
    );
    const state = envelopeDerivation({ projectRoot: root, result });
    const cached: TtscCachedProjectTransform = {
      authority: GenerationAuthority.INCOMPLETE,
      externalInputHashes: Object.fromEntries(
        Object.entries(props.recorded ?? { [input]: digest }).map(
          ([file, hash]) => [derivationIdentity(state, file), hash],
        ),
      ),
      inputHashes: {},
      membershipPolicy: PERMISSIVE_PROJECT_MEMBERSHIP_POLICY,
      projectRoot: root,
      result,
      tsconfig: path.join(root, "tsconfig.json"),
    };
    const captured = captureUniversalHostInputValidation(
      cached,
      path.join(root, "src", "main.ts"),
      props.environment ?? {},
    );
    assert.equal(cached.hostInputValidation, captured.validation);
    return captured;
  };

  ledger.row("every fact holds", () => {
    const { failures, validation } = capture({
      result: {
        environmentInputs: { MODE: "one", UNSET: null },
        workspaceInputs: {
          [root]: { entries: [[path.join(root, "absent"), "missing"]] },
        },
      },
      environment: { MODE: "one" },
    });
    assert.deepEqual(failures.entries, []);
    assert.deepEqual([...validation!.entries.keys()], [input]);
    assert.equal(validation!.entries.get(input)!.realpath, input);
    assert.equal(validation!.entries.get(input)!.readable, true);
  });

  let read = false;
  const refusals: {
    title: string;
    props: Parameters<typeof capture>[0];
    expected: { kind: string; path?: string; detail?: string }[];
  }[] = [
    {
      title: "the producer missed an observation",
      props: { result: { observationsComplete: false } },
      expected: [
        { kind: "observation-unavailable", detail: "observer-incomplete" },
      ],
    },
    {
      title: "a workspace input appeared",
      props: {
        result: {
          workspaceInputs: { [root]: { entries: [[input, "missing"]] } },
        },
      },
      expected: [{ kind: "snapshot-mismatch", path: root }],
    },
    {
      title: "the environment moved",
      props: {
        result: { environmentInputs: { MODE: "one" } },
        environment: { MODE: "two" },
      },
      expected: [{ kind: "environment-changed", detail: "MODE" }],
    },
    {
      title: "the producer could not observe the input",
      props: {
        result: {
          hostInputProofFailures: { [input]: "observation-unavailable" },
        },
      },
      expected: [
        {
          kind: "observation-unavailable",
          detail: "observation-unavailable",
          path: input,
        },
      ],
    },
    {
      title: "neither the input nor its target was observed",
      props: {
        result: {
          hostInputProofFailures: { [input]: "observation-unavailable" },
          hostInputRealpaths: {},
        },
      },
      expected: [
        {
          kind: "observation-unavailable",
          detail: "observation-unavailable",
          path: input,
        },
        { kind: "observation-unavailable", path: input },
      ],
    },
    {
      title: "no content was recorded",
      props: { result: { hostInputHashes: {} } },
      expected: [{ kind: "content-proof-missing", path: input }],
    },
    {
      title: "the content moved",
      props: { result: { hostInputHashes: { [input]: "0".repeat(64) } } },
      expected: [{ kind: "content-changed", path: input }],
    },
    {
      title: "no target was recorded",
      props: { result: { hostInputRealpaths: {} } },
      expected: [{ kind: "realpath-proof-missing", path: input }],
    },
    {
      title: "the target moved",
      props: {
        result: {
          hostInputRealpaths: { [input]: path.join(root, "tsconfig.json") },
        },
      },
      expected: [{ kind: "realpath-changed", path: input }],
    },
    {
      title: "the snapshot holds another content",
      props: { recorded: { [input]: "0".repeat(64) } },
      expected: [{ kind: "snapshot-mismatch", path: input }],
    },
    {
      title: "the input was written while it was compared",
      props: {
        operations: {
          readFile: (file) => {
            read ||= file === input;
            return fs.readFileSync(file);
          },
          lstat: (file) => {
            const stats = fs.lstatSync(file, { bigint: true });
            if (read && file === input) stats.mtimeNs += 1n;
            return stats;
          },
        },
      },
      expected: [{ kind: "changed-during-validation", path: input }],
    },
  ];
  for (const { title, props, expected } of refusals)
    ledger.row(title, () => {
      const { failures, validation } = capture(props);
      assert.equal(validation, undefined);
      assert.deepEqual(
        failures.entries,
        expected.map((entry) => ({ domain: "host", ...entry })),
      );
    });

  const blocked = {
    hostInputs: [below],
    hostInputHashes: { [below]: null },
    hostInputRealpaths: { [below]: null },
  };
  ledger.row("a regular file blocks the path", () => {
    const { failures, validation } = capture({
      result: blocked,
      recorded: { [below]: MISSING_INPUT_STATE },
    });
    assert.deepEqual(failures.entries, []);
    assert.deepEqual([...validation!.entries.keys()], [input]);
    assert.equal(validation!.entries.get(input)!.strict, true);
    assert.deepEqual([...validation!.covered], [below, input]);
    assert.equal(validation!.missing.size, 0);
  });
  ledger.row("the blocker shows no metadata", () => {
    let found = false;
    const { failures, validation } = capture({
      result: blocked,
      recorded: { [below]: MISSING_INPUT_STATE },
      operations: {
        stat: (file) => {
          found ||= file === input;
          return fs.statSync(file);
        },
        lstat: (file) => {
          if (found && file === input)
            throw Object.assign(new Error("refused"), { code: "EACCES" });
          return fs.lstatSync(file, { bigint: true });
        },
      },
    });
    assert.equal(validation, undefined);
    assert.deepEqual(failures.entries, [
      { domain: "host", kind: "blocker-metadata-unavailable", path: input },
    ]);
  });
  ledger.throwIfFailed("a host input was admitted or refused wrongly");
}
