import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { nativeInputPredicateMatches } from "../../../../../packages/unplugin/src/core/transform/inputs/nativeInputPredicateMatches";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a trace records why the listing of a folder refused a generation,
 * and changes neither the answer nor the number of looks.
 *
 * The trace exists to explain a compile that nobody expected. If it looked
 * again, it could report another state than the one that decided.
 *
 * 1. Replay a matching and a refused listing with and without a trace folder.
 * 2. Name a file as the trace folder, so that nothing can be written.
 * 3. Refuse the listing itself, with and without a trace folder.
 *
 * @evidence contracts/testing.md#behavioral-verification nativeInputPredicateMatches replays a real folder through a view that counts its listings, and the trace files are read back.
 * @evidence contracts/testing.md#independent-expectations The recorded and the refused digest are written by the test, and so is the error. Each event has to carry exactly these values.
 * @evidence contracts/testing.md#distinguishing-cases A match against a refusal, a trace against none and against one that cannot be written, and another listing against one that fails.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary folders. The trace folder is an argument, so the environment of the process is not changed.
 */
export function test_a_refused_directory_replay_is_traced_without_another_look(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-directory-replay-"),
  );
  TestProject.writeFiles(root, { "members/a": "a", "members/z/.keep": "" });
  const members = path.join(root, "members");
  const traces = TestProject.tmpdir("ttsc-directory-trace-");
  const digest = (text: string): string =>
    createHash("sha256").update(text).digest("hex");
  const recorded = {
    digest: digest("a\0file\0\0z\0directory\0"),
    identityStable: true,
    kind: "directory",
    realpath: members,
    scope: "watch",
    version: 1,
  } as const;
  const other = { ...recorded, digest: digest("different directory") };
  const view = transformFilesystem(createTtscTransformCache());
  let looks = 0;
  const counted: typeof view = {
    ...view,
    readdir: (location) => {
      looks++;
      return view.readdir(location);
    },
    readdirRaw: (location) => {
      looks++;
      return view.readdirRaw!(location);
    },
  };
  const identities = createHostPathIdentityContext(
    DEFAULT_FILESYSTEM_OPERATIONS,
  );
  const replay = (
    predicate: typeof recorded | typeof other,
    through: typeof view,
    trace?: string,
  ): boolean =>
    nativeInputPredicateMatches(
      members,
      predicate,
      through,
      identities,
      trace === undefined ? {} : { TTSC_E2E_TRACE: trace },
    );
  const events = (): { event?: unknown; data?: unknown }[] =>
    fs
      .readdirSync(traces)
      .filter((name) => name.endsWith(".jsonl"))
      .flatMap((name) =>
        fs
          .readFileSync(path.join(traces, name), "utf8")
          .trim()
          .split(/\r?\n/)
          .map((line) => JSON.parse(line)),
      );

  assert.equal(replay(other, counted), false);
  assert.equal(looks, 1);
  assert.deepEqual(fs.readdirSync(traces), [], "no trace is asked for");
  assert.equal(replay(recorded, counted, traces), true);
  assert.deepEqual(fs.readdirSync(traces), [], "a match is no refusal");
  assert.equal(replay(other, counted, traces), false);
  assert.equal(looks, 3, "the trace takes no look of its own");
  const refused = {
    file: members,
    version: 1,
    kind: "directory",
    identityStable: true,
    expectedDigest: other.digest,
    currentDigest: recorded.digest,
    expectedRealpath: members,
    currentRealpath: members,
    stage: "digest-mismatch",
    error: null,
    writerRuntime: process.version,
  };
  assert.deepEqual(
    events().map(({ data, event }) => ({ data, event })),
    [{ data: refused, event: "native-directory-replay-refused" }],
  );
  assert.equal(
    replay(other, counted, path.join(members, "a")),
    false,
    "a trace that cannot be written changes nothing",
  );
  assert.equal(looks, 4);

  const deny = (): never => {
    throw Object.assign(new Error("directory query denied"), {
      code: "EACCES",
    });
  };
  const denied = { ...view, readdir: deny, readdirRaw: deny };
  assert.equal(replay(recorded, denied), false);
  assert.equal(replay(recorded, denied, traces), false);
  assert.deepEqual(
    events().map(({ data }) => data),
    [
      refused,
      {
        ...refused,
        currentDigest: null,
        error: {
          code: "EACCES",
          message: "directory query denied",
          name: "Error",
        },
        expectedDigest: recorded.digest,
        stage: "directory-read",
      },
    ],
    "the traced refusal alone is recorded",
  );
}
