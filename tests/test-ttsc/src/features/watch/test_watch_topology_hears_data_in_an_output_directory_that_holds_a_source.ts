import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies declared data in the output directory is heard while the directory
 * also holds a source, and passed over once it holds outputs alone.
 *
 * A directory that only a build writes can be left out as a whole. One source
 * in it proves that somebody else writes there too, so its data counts again.
 *
 * 1. Author a project whose last member lies in the output directory, declare two
 *    data files there and edit each: both have a watch and are reported.
 * 2. Move that member out: the same declarations have no watch, and an edit is not
 *    reported.
 * 3. Declare data in a directory whose name only begins like that of the output
 *    directory: its edit is reported.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology decides from the members and the options, and answers through the roots it watches and its public reports.
 * @evidence contracts/testing.md#independent-expectations The place of the one moved source decides, and each expected report names the edited file.
 * @evidence contracts/testing.md#distinguishing-cases The declarations stay the same while one source moves. The neighbor shares the beginning of the name and lies outside.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the members and the file events, and owns its folder. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_hears_data_in_an_output_directory_that_holds_a_source(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-overlap-source-"),
  );
  const sources = path.join(root, "source");
  const output = path.join(root, "generated");
  fs.mkdirSync(sources);
  fs.mkdirSync(output);
  const overlap = path.join(output, "compiler.ts");
  const members = [path.join(sources, "earlier.ts"), overlap];
  for (const member of members)
    fs.writeFileSync(member, "export const value = 1;\n");
  const configure = (): void =>
    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { outDir: "generated", rootDir: "." },
        files: members.map((member) => path.relative(root, member)),
      }),
    );
  configure();
  const declared = ["plugin-first.json", "plugin-second.json"].map((name) =>
    path.join(output, name),
  );
  const ledger = new TestFailureLedger();
  const watch = new AuthoredTopology(root, () => [...members], { emit: true });
  /** The plugin that declares the inputs belongs to the source directory. */
  const declare = (files: string[]): void =>
    watch.topology.setProjectInputs({ root: sources, files, globs: [] });
  const reports = async (file: string): Promise<void> => {
    const changes = await watch.edit(file, '{"input":true}\n');
    assert.ok(
      changes.some(
        (change) => change.kind === "project" && change.path === file,
      ),
      `the edit of ${file} reported ${JSON.stringify(changes)}`,
    );
  };
  try {
    watch.topology.refresh(false);
    await ledger.rowAsync("beside a source", async () => {
      declare(declared);
      for (const file of declared)
        assert.ok(
          watch.inputRoots.some((place) => {
            const relative = path.relative(place, file);
            return (
              relative.split(path.sep)[0] !== ".." && !path.isAbsolute(relative)
            );
          }),
          `nobody watches ${file}`,
        );
      for (const file of declared) await reports(file);
    });
    await ledger.rowAsync("beside outputs alone", async () => {
      const moved = path.join(sources, "compiler.ts");
      fs.renameSync(overlap, moved);
      members[1] = moved;
      configure();
      watch.topology.refresh(false);
      declare(declared);
      assert.deepEqual(watch.inputRoots, []);
      const changes = await watch.edit(
        declared[0]!,
        '{"product":true}\n',
        true,
      );
      assert.deepEqual(
        changes.filter((change) => change.kind === "project"),
        [],
      );
    });
    await ledger.rowAsync("in a directory with a longer name", async () => {
      const neighbor = path.join(root, "generated-other", "plugin.json");
      fs.mkdirSync(path.dirname(neighbor));
      declare([neighbor]);
      await reports(neighbor);
    });
  } finally {
    watch.close();
  }
  ledger.throwIfFailed("a watch misjudged data in an output directory");
}
