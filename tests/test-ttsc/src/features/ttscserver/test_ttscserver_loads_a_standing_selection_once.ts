import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { selectStableLSPPlugins } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/selectStableLSPPlugins";
import { witnessLSPReloadInputs } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/witnessLSPReloadInputs";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies a language-server session loads its plugin selection once when the
 * inputs it reports stood since before the load, and confirms it by a second
 * load when one of them moved meanwhile (samchon/ttsc#2310).
 *
 * Every start loaded all plugins and asked every host for its inputs twice,
 * even for a project nobody had touched for days.
 *
 * 1. Load a selection whose reload file, linked file, absent files and reload
 *    directories nothing moves: one load.
 * 2. During the first load, edit the reload file, edit the link's target, point
 *    the link at an equally old file, create an absent file, remove a file with
 *    its folder, add a directory entry, create a named entry, create or remove
 *    a reload directory, or replace a directory above an input, one nothing
 *    inside counts for, or the project itself by an older one: two loads each.
 * 3. Create an unrelated entry beside the project: one load.
 * 4. Let the proven inputs move once, then let no confirmation ever agree: two
 *    loads, and an undefined answer after every attempt. Let an input move
 *    during the first load and the first confirmation refuse: the third load is
 *    judged by what moved since it began, so it is the last.
 *
 * @evidence contracts/testing.md#behavioral-verification The real selection loop and the real witness run over real files; the number of loads and the accepted selection are observed.
 * @evidence contracts/testing.md#independent-expectations Whether each authored change concerns a reported input is written beside it, and the expected loads follow from the acceptance rule.
 * @evidence contracts/testing.md#distinguishing-cases Each way an input can move has a row, a replacement with old times among them; unrelated entries, moved proofs and endless disagreement are separate rows.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary project and starts no process; only the plugin load itself is supplied.
 */
export async function test_ttscserver_loads_a_standing_selection_once(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttscserver-standing-selection-"),
  );
  /** `directory` holds a copy of the project that lies in `app`. */
  const fixture = (name: string, directory: string = "app") => {
    const project = path.join(root, name, directory);
    const at = (...segments: string[]) => path.join(project, ...segments);
    for (const folder of [
      "absent",
      "config",
      "frame",
      "frame-before",
      "lib",
      "named",
      "old",
      "real",
      "spare",
      path.join("spot", "standing"),
      path.join("vault", "folder"),
      "void",
      "wait",
    ])
      fs.mkdirSync(at(folder), { recursive: true });
    for (const file of ["config", "old"])
      fs.writeFileSync(at(file, "rules.json"), "{}\n");
    fs.writeFileSync(at("lib", "entry.ts"), "export {};\n");
    for (const file of ["real", "spare"])
      fs.writeFileSync(at(file, "base.json"), "{}\n");
    fs.writeFileSync(at("vault", "folder", "more.json"), "{}\n");
    // Beside the project's own entries, whose folder counts by identity alone:
    // only the link itself tells that it was pointed elsewhere.
    fs.symlinkSync(
      path.join(root, name, "app", "real"),
      at("linked"),
      "junction",
    );
    return { at, project };
  };
  type Fixture = ReturnType<typeof fixture>;
  const rows: {
    loads: number;
    move?: (fixture: Fixture) => void;
    name: string;
  }[] = [
    { loads: 1, name: "standing" },
    {
      loads: 2,
      move: ({ at }) => fs.writeFileSync(at("config", "rules.json"), "[]\n"),
      name: "reload file edited",
    },
    {
      loads: 2,
      move: ({ at }) => fs.writeFileSync(at("real", "base.json"), "[]\n"),
      name: "linked file edited",
    },
    {
      loads: 2,
      move: ({ at }) => fs.writeFileSync(at("absent", "more.json"), "{}\n"),
      name: "absent file created",
    },
    {
      loads: 2,
      move: ({ at }) => fs.writeFileSync(at("lib", "added.ts"), "export {};\n"),
      name: "directory entry added",
    },
    {
      loads: 2,
      move: ({ at }) => fs.writeFileSync(at("named", "go.mod"), "module a\n"),
      name: "named entry created",
    },
    {
      loads: 2,
      move: ({ at }) => {
        fs.renameSync(at("config"), at("config-before"));
        fs.renameSync(at("old"), at("config"));
      },
      name: "directory replaced by an older one",
    },
    {
      loads: 2,
      move: ({ at }) => {
        fs.unlinkSync(at("linked"));
        fs.symlinkSync(at("spare"), at("linked"), "junction");
      },
      name: "link pointed at an equally old file",
    },
    {
      loads: 2,
      move: ({ at }) => fs.rmSync(at("vault", "folder"), { recursive: true }),
      name: "file removed with its folder",
    },
    {
      loads: 2,
      move: ({ at }) => {
        fs.mkdirSync(at("void", "folder"));
        fs.writeFileSync(at("void", "folder", "more.json"), "{}\n");
      },
      name: "absent file created with its folder",
    },
    {
      loads: 2,
      move: ({ at }) => fs.mkdirSync(at("wait", "later")),
      name: "reload directory created",
    },
    {
      loads: 2,
      move: ({ at }) => fs.rmdirSync(at("spot", "standing")),
      name: "reload directory removed",
    },
    {
      loads: 2,
      move: ({ at }) => {
        fs.rmdirSync(at("frame"));
        fs.renameSync(at("frame-before"), at("frame"));
      },
      name: "directory no entry counts for replaced by an older one",
    },
    {
      loads: 2,
      move: ({ project }) => {
        fs.renameSync(project, project + "-moved");
        fs.renameSync(path.join(project, "..", "twin"), project);
      },
      name: "project replaced by an older copy",
    },
    {
      loads: 1,
      move: ({ project }) =>
        fs.writeFileSync(path.join(project, "..", "unrelated.log"), "log\n"),
      name: "unrelated entry beside the project",
    },
  ];
  const fixtures = rows.map((_, index) => {
    fixture(`row-${index}`, "twin");
    return fixture(`row-${index}`);
  });
  const loop = fixture("loop");
  const again = fixture("again");
  // File times keep a slack before the witness that follows them.
  await waitPastFileTimeSlack(root);

  const run = (
    { at, project }: Fixture,
    options: {
      capture?: (load: number) => boolean;
      confirms?: () => boolean;
      move?: () => void;
    },
  ) => {
    let loads = 0;
    const accepted = selectStableLSPPlugins({
      attempts: 3,
      capture: (load: number) =>
        options.capture?.(load) === false ? undefined : `captured ${load}`,
      confirms: () => options.confirms?.() !== false,
      inputs: () => ({
        directories: [
          { location: at("lib") },
          { location: at("named"), names: ["go.mod"] },
          { location: at("frame"), names: [] },
          { location: at("spot", "standing") },
          { location: at("wait", "later") },
        ],
        files: [
          at("config", "rules.json"),
          at("linked", "base.json"),
          at("absent", "more.json"),
          at("vault", "folder", "more.json"),
          at("void", "folder", "more.json"),
        ],
      }),
      project,
      select: () => {
        if (++loads === 1) options.move?.();
        return loads;
      },
      witness: witnessLSPReloadInputs(project),
    });
    return { accepted, loads };
  };

  const ledger = new TestFailureLedger();
  const verify = (
    name: string,
    actual: ReturnType<typeof run>,
    loads: number,
    accepted: boolean = true,
  ): void =>
    ledger.row(name, () =>
      assert.deepEqual(actual, {
        accepted: accepted
          ? { inputs: `captured ${loads}`, selection: loads }
          : undefined,
        loads,
      }),
    );

  // 1 to 3.
  for (const [index, { loads, move, name }] of rows.entries()) {
    const target = fixtures[index]!;
    verify(name, run(target, { move: () => move?.(target) }), loads);
  }

  // 4. The loop alone.
  verify(
    "a moved proof is confirmed",
    run(loop, { capture: (load) => load !== 1 }),
    2,
  );
  verify(
    "endless disagreement is reported",
    run(loop, { capture: (load) => load % 2 === 0, confirms: () => false }),
    6,
    false,
  );

  // A later attempt has a witness of its own.
  verify(
    "a refused confirmation starts over",
    run(again, {
      confirms: () => {
        // It settles before it returns, so the next witness follows the edit.
        void waitPastFileTimeSlack(root);
        return false;
      },
      move: () => fs.writeFileSync(again.at("config", "rules.json"), "[]\n"),
    }),
    3,
  );
  ledger.throwIfFailed("selections were loaded a wrong number of times");
}
