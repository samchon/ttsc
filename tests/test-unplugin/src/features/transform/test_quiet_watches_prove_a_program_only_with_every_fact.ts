import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { TRANSFORM_CLOCK_REFERENCE_DIRECTORIES } from "../../../../../packages/unplugin/src/core/transform/clock/TRANSFORM_CLOCK_REFERENCE_DIRECTORIES";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { matchesNarrowPersistentInputs } from "../../../../../packages/unplugin/src/core/transform/validation/matchesNarrowPersistentInputs";
import { notificationsProveProgramUnchanged } from "../../../../../packages/unplugin/src/core/transform/validation/notificationsProveProgramUnchanged";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies quiet watches keep a whole program only while the generation holds
 * every fact that silence has to be compared with.
 *
 * The proof reads no file. A generation without its graph, or a watch that lost
 * its authority, would let it accept a program nobody checked.
 *
 * 1. Observe a program, watch it quietly and require that both proofs hold.
 * 2. Withdraw one fact or one authority at a time and require a refusal.
 * 3. Let a watch lose only its view of the walk, and walk before and after a new
 *    module appears.
 *
 * @evidence contracts/testing.md#behavioral-verification The proof of a whole program and the proof of one module run on a generation observed from real files.
 * @evidence contracts/testing.md#independent-expectations A withheld fact cannot be compared, and a module that the unit adds is not in the program.
 * @evidence contracts/testing.md#distinguishing-cases Every row starts from the accepted state and moves one part. An edit of a document outside the program is accepted, and one of a module is refused.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary projects. The watch states are authored and no watch opens.
 */
export function test_quiet_watches_prove_a_program_only_with_every_fact(): void {
  const ledger = new TestFailureLedger();
  const observe = (): {
    cached: TtscCachedProjectTransform;
    main: string;
    project: TtscProjectMutationTracker;
    host: TtscProjectMutationTracker;
  } => {
    const root = TestProject.physicalPath(
      TestProject.createProject({
        "tsconfig.json": '{"include":["src"]}',
        "README.md": "unit\n",
        "src/main.ts": "export {};\n",
      }),
    );
    const main = path.join(root, "src", "main.ts");
    const quiet = (covered: string[]): TtscProjectMutationTracker => ({
      changes: new Set<string>(),
      changesOmitted: false,
      close: () => undefined,
      contentAuthoritative: true,
      covered: new Set(covered),
      failed: false,
      membershipChanged: false,
      unverified: false,
    });
    const cached = observeValidationUnitGeneration(root, {
      type: "success",
      typescript: { "src/main.ts": "export {};\n" },
      graph: { edges: { "src/main.ts": [] }, globals: [], configs: [] },
    });
    const project = quiet([main]);
    const host = quiet([]);
    cached.projectMutationTracker = project;
    cached.hostInputMutationTracker = host;
    TRANSFORM_CLOCK_REFERENCE_DIRECTORIES.set(
      cached,
      TestProject.tmpdir("ttsc-quiet-watches-clock-"),
    );
    return { cached, main, project, host };
  };
  type Observed = ReturnType<typeof observe>;
  const program = ({ cached }: Observed): boolean =>
    notificationsProveProgramUnchanged(cached);
  const single = ({ cached, main }: Observed): boolean | undefined =>
    matchesNarrowPersistentInputs(cached, main);

  ledger.row("quiet watches", () => {
    const observed = observe();
    assert.equal(program(observed), true);
    assert.equal(single(observed), true);
  });
  ledger.row("an edit outside the program", () => {
    const observed = observe();
    observed.project.changes.add(
      path.join(observed.cached.projectRoot, "README.md"),
    );
    assert.equal(program(observed), true);
  });
  ledger.row("no graph", () => {
    const observed = observe();
    const { graph: _graph, ...result } = observed.cached
      .result as ITtscCompilerTransformation.ISuccess;
    observed.cached.result = result;
    assert.equal(program(observed), false);
  });
  ledger.row("no admitted host inputs", () => {
    const observed = observe();
    delete observed.cached.hostInputValidation;
    assert.equal(program(observed), false);
    assert.equal(single(observed), undefined, "the complete proof decides");
  });
  const refused: [string, (observed: Observed) => void][] = [
    ["an edited module", ({ project, main }) => project.changes.add(main)],
    ["an event of the host", ({ host, main }) => host.changes.add(main)],
    ["omitted events", ({ project }) => (project.changesOmitted = true)],
    ["a new member", ({ project }) => (project.membershipChanged = true)],
    ["no content", ({ project }) => (project.contentAuthoritative = false)],
    ["a failed watch", ({ project }) => (project.failed = true)],
    ["a host watch with a gap", ({ host }) => (host.unverified = true)],
    ["no host watch", ({ cached }) => delete cached.hostInputMutationTracker],
  ];
  for (const [title, move] of refused)
    ledger.row(title, () => {
      const observed = observe();
      move(observed);
      assert.equal(program(observed), false);
    });
  for (const [title, prove] of [
    ["the program", program],
    ["one module", single],
  ] as const)
    ledger.row(`a gap in the walk of ${title}`, () => {
      const observed = observe();
      observed.project.unverified = true;
      assert.equal(prove(observed), true, "a walk closes the gap");
      assert.equal(observed.project.unverified, false);
      fs.writeFileSync(
        path.join(path.dirname(observed.main), "later.ts"),
        "export {};\n",
      );
      observed.project.unverified = true;
      assert.equal(prove(observed), false, "a module appeared in the gap");
    });
  ledger.throwIfFailed("quiet watches proved the wrong programs");
}
