import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ArtifactInputs } from "../../../../packages/graph/src/model/ArtifactInputs";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies graph artifacts are published again only for an entry that a sidecar
 * counts in a reload directory (samchon/ttsc#2146).
 *
 * The whole listing stood for the config's resolution, so any file created
 * beside the config ran every sidecar's publication again.
 *
 * 1. Read a snapshot that names two entries of a directory, one of them missing.
 *    Create an unrelated file: the state stays. Create the missing entry, and
 *    retarget a counted link: each moves it.
 * 2. Read the same snapshot without names: the unrelated file moves the state.
 * 3. Merge several answers, three of them empty or broken: a path counts once, a
 *    tree named shallow and deep is walked deep, what either pattern of a tree
 *    counts is counted, and each answer has its own root.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual snapshot reader and input fingerprint run over real files.
 * @evidence contracts/testing.md#independent-expectations The test authors the names and each change, so which states differ is known.
 * @evidence contracts/testing.md#distinguishing-cases An uncounted creation, a counted creation, a link retarget and a directory without names differ in one respect each.
 * @evidence contracts/testing.md#execution-ownership In-process calls over one temporary directory with a junction; no sidecar starts.
 */
export function test_artifact_inputs_count_the_entries_a_reload_directory_names(): void {
  const root = TestProject.tmpdir("ttsc-graph-entries-");
  const at = (name: string): string => path.join(root, name);
  for (const target of ["first", "second"]) fs.mkdirSync(at(target));
  const linkTo = (target: string): void => {
    fs.rmSync(at("dep"), { force: true, recursive: true });
    fs.symlinkSync(at(target), at("dep"), "junction");
  };
  linkTo("first");
  const state = (names?: string[]): string =>
    ArtifactInputs.fingerprint(
      ArtifactInputs.read(
        [
          JSON.stringify({
            files: [],
            globs: [],
            reloadDirectories: [root],
            ...(names === undefined
              ? {}
              : { reloadDirectoryEntries: { [root]: names } }),
            root,
          }),
        ],
        { cwd: root, tsconfig: "tsconfig.json" },
      ),
    );
  const names = ["dep", "lint.config.ts"];

  const [named, whole] = [state(names), state()];
  fs.writeFileSync(at("debug.log"), "");
  assert.equal(state(names), named, "nobody resolves through the log file");
  assert.notEqual(state(), whole, "a directory without names counts whole");

  linkTo("second");
  const retargeted = state(names);
  assert.notEqual(retargeted, named, "another package answers the name");
  fs.writeFileSync(at("lint.config.ts"), "");
  assert.notEqual(state(names), retargeted, "a config appeared");

  const other = at("zone");
  assert.deepEqual(
    ArtifactInputs.read(
      [
        null,
        "null",
        "not JSON",
        JSON.stringify({
          files: ["b.md", "a.md"],
          globs: [
            "api/*.md",
            "api/**/*.txt",
            "src/**",
            "src/*.md",
            "docs/*.md",
            "docs/**",
            "one.md",
          ],
          reloadFiles: ["a.md"],
          reloadDirectories: ["conf"],
        }),
        JSON.stringify({ root: other, files: ["a.md"] }),
      ],
      { cwd: root, tsconfig: "tsconfig.json" },
    ),
    {
      directories: [
        { path: at("api"), recursive: true, ends: [".MD", ".TXT"] },
        { path: at("conf"), recursive: false },
        { path: at("docs"), recursive: true },
        { path: at("src"), recursive: true },
      ],
      files: [at("a.md"), at("b.md"), at("one.md"), path.join(other, "a.md")],
    },
  );
}
