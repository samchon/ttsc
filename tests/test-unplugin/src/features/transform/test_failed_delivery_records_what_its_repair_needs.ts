import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { derivationIdentity } from "../../../../../packages/unplugin/src/core/transform/envelope/derivationIdentity";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { hostInputStateHash } from "../../../../../packages/unplugin/src/core/transform/inputs/hostInputStateHash";
import type { TtscProjectRegistration } from "../../../../../packages/unplugin/src/core/transform/watch/TtscProjectRegistration";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { notifyFailedGenerationInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyFailedGenerationInputs";
import { notifyWatchInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyWatchInputs";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a failed delivery leaves the state from which its repair is judged,
 * and says so when it cannot leave any.
 *
 * The next start compares the disk with that state. An input kept in the state
 * of the failed compile would look repaired before anybody edited it, and a
 * host that was not told of a missing record would keep the failure in its
 * cache.
 *
 * 1. Fail over a compiler source tree and read the tree from the record.
 * 2. Fail an output that no record may carry.
 * 3. Fail over a workspace whose input moved since the compile read it.
 * 4. Ask which modules a wave of many changes affects.
 *
 * @evidence contracts/testing.md#behavioral-verification The hand-over runs with a real project, and its record is read back from the disk.
 * @evidence contracts/testing.md#independent-expectations The unit authors the digest of the tree and the stale state, and it reads the current state itself.
 * @evidence contracts/testing.md#distinguishing-cases A recorded failure stands beside one that cannot be recorded, and a wave with the routing file beside one of the same size without it.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with supplied hooks. No compiler or host runs.
 */
export function test_failed_delivery_records_what_its_repair_needs(): void {
  const ledger = new TestFailureLedger();
  const setup = () => {
    const root = TestProject.physicalPath(
      TestProject.createProject({
        "tsconfig.json": '{"files":["main.ts"]}',
        "main.ts": "export {};\n",
        "input.json": "{}",
        "route.json": "{}",
        "compiler/driver.go": "package driver\n",
      }),
    );
    const at = (name: string): string => path.join(root, name);
    const tsconfig = at("tsconfig.json");
    const registered: TtscProjectRegistration[] = [];
    let volatile = 0;
    return {
      at,
      cached: {
        authority: GenerationAuthority.INCOMPLETE,
        inputHashes: {},
        membershipPolicy: readProjectMembershipPolicy(tsconfig),
        projectRoot: root,
        result: { type: "exception", error: new Error("no compiler") },
        tsconfig,
      } as TtscCachedProjectTransform,
      hooks: {
        markVolatile: () => void volatile++,
        project: {
          register: (registration: TtscProjectRegistration) =>
            void registered.push(registration),
          toolDirectory: at(".ttsc"),
        },
      },
      registered,
      selection: {
        consulted: [],
        filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
        tsconfig,
      },
      volatile: () => volatile,
    };
  };

  ledger.row("a compiler source tree", () => {
    const { at, cached, hooks, registered, selection, volatile } = setup();
    const tree = { file: at("compiler"), digest: "0".repeat(64) };
    cached.failedCompilerSource = tree;
    cached.externalInputPaths = [tree.file];
    notifyFailedGenerationInputs(hooks, cached, at("main.ts"), selection);
    assert.equal(registered.length, 1);
    assert.equal(registered[0]!.failed, true);
    const record = readProjectRecordFile(
      projectRecordFile(at(".ttsc"), cached.tsconfig),
    );
    assert.deepEqual(record?.recoveryTree, tree);
    assert.deepEqual(
      Object.keys(record!.inputs),
      [cached.tsconfig],
      "the tree is no single input",
    );
    assert.equal(volatile(), 0);
  });
  ledger.row("an output that no record may carry", () => {
    const { at, cached, hooks, registered, selection, volatile } = setup();
    cached.authority = GenerationAuthority.FRESH_SINGLE;
    notifyFailedGenerationInputs(hooks, cached, at("main.ts"), selection);
    assert.deepEqual(registered, []);
    assert.equal(volatile(), 1);
    assert.equal(fs.existsSync(at(".ttsc")), false);
  });
  ledger.row("a workspace whose input moved", () => {
    const { at, cached, selection } = setup();
    const input = at("input.json");
    const workspace = { entries: [] };
    cached.result = {
      type: "failure",
      diagnostics: [],
      typescript: {},
      workspaceInputs: { [input]: workspace },
    };
    cached.externalInputPaths = [input];
    cached.externalInputHashes = {
      [derivationIdentity(envelopeDerivation(cached), input)]: "before",
    };
    const watched: TtscWatchInput[] = [];
    notifyFailedGenerationInputs(
      { addWatchFiles: (inputs) => void watched.push(...inputs) },
      cached,
      at("main.ts"),
      selection,
    );
    const evidence = watched.find(({ file }) => file === input)?.evidence;
    assert.deepEqual(evidence?.workspace, workspace);
    assert.deepEqual(evidence?.state, {
      codec: "host",
      hash: hostInputStateHash(input),
    });
  });
  ledger.row("a wave of many changes", () => {
    const { at, cached, hooks, registered, selection } = setup();
    cached.result = {
      type: "success",
      graph: { configs: [], edges: {}, globals: [] },
      typescript: { "main.ts": "" },
    };
    notifyWatchInputs(hooks, cached, at("main.ts"), {
      ...selection,
      consulted: [at("route.json")],
    });
    const affected = (last: string) =>
      registered[0]!.affected!(
        at("main.ts"),
        new Set([..."abcdefgh"].map((name) => at(name)).concat(at(last))),
      );
    assert.equal(affected("other.json"), false);
    assert.equal(affected("route.json"), true);
  });
  ledger.throwIfFailed("a failed delivery left the wrong state");
}
