import assert from "node:assert/strict";
import type fs from "node:fs";
import path from "node:path";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { isProjectWalkDirectory } from "../../../../../packages/unplugin/src/core/transform/project/isProjectWalkDirectory";
import { isProjectWalkPath } from "../../../../../packages/unplugin/src/core/transform/project/isProjectWalkPath";
import { reportsProgramMembership } from "../../../../../packages/unplugin/src/core/transform/project/reportsProgramMembership";
import { walkProjectInputs } from "../../../../../packages/unplugin/src/core/transform/project/walkProjectInputs";
import { lacksProgramOutput } from "../../../../../packages/unplugin/src/core/transform/validation/lacksProgramOutput";
import type { ITtscProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/ITtscProjectMembershipPolicy";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { containsProjectRootFile } from "../../../../../packages/unplugin/src/core/tsconfig/containsProjectRootFile";
import { selectReferencedProject } from "../../../../../packages/unplugin/src/core/tsconfig/selectReferencedProject";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies every function that asks whether a path can be a file of the program
 * answers alike for one path.
 *
 * The walk, its two predicates and the event filter have to agree, or an input
 * lands in no snapshot and its edit is never seen. The choice of a project and
 * the judgment of a module without an output ask a stricter question, and have
 * to agree with each other.
 *
 * 1. Lay one tree under the Windows and under the POSIX grammar.
 * 2. For a readable config and for one that cannot be read, walk the tree, and ask
 *    the predicates about each file and each folder.
 * 3. Ask which files are root files of the project, and on the host's own grammar
 *    ask the two consumers of that answer too.
 *
 * @evidence contracts/testing.md#behavioral-verification Seven product functions answer for the same paths, and the walk enumerates the tree itself.
 * @evidence contracts/testing.md#independent-expectations One written table gives the answers. They follow from TypeScript's rules for `files`, `include` and `exclude`, and from the names that a walk without a config leaves out.
 * @evidence contracts/testing.md#distinguishing-cases The table holds a file excluded by its folder, by its own name and by a wildcard, a listed file inside and outside of an excluded folder, package and hidden folders, and a name that no program takes. Where the walk and the root files differ on purpose, the two columns differ.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The tree is described by file operations, so both grammars run on every host and nothing is written.
 */
export function test_every_question_about_membership_has_one_answer_for_a_path(): void {
  // Whether the walk takes the file with the config, whether it is a root file
  // of that project, and whether the walk takes it without a readable config.
  const files: Record<string, [boolean, boolean, boolean]> = {
    "src/main.ts": [true, true, true],
    "src/deep/view.ts": [true, true, true],
    // The walk ignores a wildcard of `exclude`: a wrong match would hide a file.
    "src/main.spec.ts": [true, false, true],
    // It applies the other entries to folders alone.
    "src/single.ts": [true, false, true],
    "src/out/built.ts": [false, false, true],
    // The compiler takes a listed file, and reports it as an input by itself.
    "src/out/listed.ts": [false, true, true],
    "src/node_modules/dep/index.ts": [false, false, false],
    "src/.cache/output.ts": [false, false, true],
    "generated/listed.ts": [true, true, true],
    "generated/other.ts": [false, false, true],
    "node_modules/listed/index.ts": [true, true, false],
    "node_modules/other/index.ts": [false, false, false],
    ".git/hook.ts": [false, false, false],
    "docs/guide.ts": [false, false, true],
  };
  const folders: Record<string, [boolean, boolean]> = {
    src: [true, true],
    "src/deep": [true, true],
    "src/out": [false, true],
    "src/node_modules": [false, false],
    "src/node_modules/dep": [false, false],
    "src/.cache": [false, true],
    generated: [true, true],
    node_modules: [true, false],
    "node_modules/listed": [true, false],
    "node_modules/other": [false, false],
    ".git": [false, false],
    docs: [false, true],
  };
  const names = Object.keys(files);
  const ledger = new TestFailureLedger();
  for (const [platform, root] of [
    ["win32", "C:\\project"],
    ["linux", "/project"],
  ] as const) {
    const pathApi = platform === "win32" ? path.win32 : path.posix;
    const at = (name: string): string => pathApi.join(root, ...name.split("/"));
    // No program takes the last one, whatever the config says.
    const filesystem = createTree(platform, root, [
      ...names.map(at),
      at("src/note.txt"),
    ]);
    const readable = createPolicy(at);
    for (const [label, policy, column] of [
      ["readable", readable, 0],
      ["unreadable", PERMISSIVE_PROJECT_MEMBERSHIP_POLICY, 1],
    ] as const) {
      const walked = (name: string): boolean =>
        files[name]![column === 0 ? 0 : 2];
      const entered = (name: string): boolean => folders[name]![column];
      const walk = walkProjectInputs(root, filesystem, policy);
      const row = (name: string, body: () => void): void =>
        ledger.row(`${platform}, ${label}: ${name}`, body);
      row("the walk", () => {
        assert.equal(walk.complete, true);
        assert.deepEqual(walk.files, names.filter(walked).map(at).sort());
        assert.deepEqual(
          walk.directories.map((directory) => directory.path).sort(),
          [root, ...Object.keys(folders).filter(entered).map(at)].sort(),
        );
      });
      const membership = (name: string): boolean =>
        reportsProgramMembership(
          root,
          at(name),
          pathApi.basename(at(name)),
          policy,
          filesystem,
        );
      for (const name of [...names, "src/note.txt"])
        row(name, () => {
          const expected = name in files && walked(name);
          assert.equal(
            isProjectWalkPath(root, at(name), undefined, filesystem, policy),
            expected,
            "the predicate of the walk",
          );
          assert.equal(membership(name), expected, "an event");
        });
      for (const name of Object.keys(folders))
        row(name, () => {
          const parts = name.split("/");
          assert.equal(
            parts.every((_, index) =>
              isProjectWalkDirectory(
                at(parts.slice(0, index + 1).join("/")),
                policy,
                platform,
              ),
            ),
            entered(name),
            "the predicate of a folder, asked from the root down",
          );
          assert.equal(membership(name), entered(name), "a new folder");
        });
    }
    for (const name of names)
      ledger.row(`${platform}, a root file: ${name}`, () => {
        const expected = files[name]![1];
        assert.equal(
          containsProjectRootFile(at(name), readable, platform),
          expected,
        );
        // The two consumers read the grammar of the host.
        if ((platform === "win32") !== (process.platform === "win32")) return;
        assert.equal(
          lacksProgramOutput(
            {
              membershipPolicy: readable,
              projectRoot: root,
              result: { type: "success", typescript: {} },
            } as unknown as TtscCachedProjectTransform,
            at(name),
            at(name),
          ),
          !expected,
          "a module without an output",
        );
        const nearest = at("tsconfig.json");
        const child = at("tsconfig.src.json");
        assert.equal(
          selectReferencedProject(at(name), nearest, {
            isFile: () => true,
            readEntry: (tsconfig) =>
              tsconfig === nearest
                ? {
                    policy: {
                      ...readable,
                      rootFileSpecs: { files: [], include: [] },
                    },
                    references: [child],
                  }
                : { policy: readable, references: [] },
          }).tsconfig,
          expected ? child : nearest,
          "the project of a solution",
        );
      });
  }
  ledger.throwIfFailed("two questions about one path disagree");
}

/** `src` without what `exclude` names, and three files listed by name. */
function createPolicy(
  at: (name: string) => string,
): ITtscProjectMembershipPolicy {
  return {
    excludedDirectories: [at("src/out"), at("src/single.ts")],
    inputExtensions: [".ts", ".json"],
    rootFileSpecs: {
      exclude: [at("src/**/*.spec.ts")],
      files: [
        at("src/out/listed.ts"),
        at("generated/listed.ts"),
        at("node_modules/listed/index.ts"),
      ],
      include: [at("src")],
    },
    sources: [],
    useCaseSensitiveFileNames: true,
  };
}

/** File operations over a tree that exists in memory alone. */
function createTree(
  platform: "linux" | "win32",
  root: string,
  files: readonly string[],
): TtscTransformFilesystemOperations {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const folders = new Map<string, Map<string, boolean>>([[root, new Map()]]);
  for (const file of files) {
    let child = file;
    while (child !== root) {
      const parent = pathApi.dirname(child);
      if (!folders.has(parent)) folders.set(parent, new Map());
      folders.get(parent)!.set(pathApi.basename(child), child !== file);
      child = parent;
    }
  }
  const kind = (directory: boolean) => ({
    isDirectory: () => directory,
    isFile: () => !directory,
    isSymbolicLink: () => false,
  });
  const stat = (location: string): fs.BigIntStats => {
    const directory = folders.has(location);
    if (!directory && !files.includes(location))
      throw new Error(`${location} does not exist`);
    return kind(directory) as unknown as fs.BigIntStats;
  };
  return {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    lstat: stat,
    platform,
    readdir: (location) =>
      [...folders.get(location)!].map(
        ([name, directory]) =>
          ({ name, ...kind(directory) }) as unknown as fs.Dirent,
      ),
    statBigInt: stat,
  };
}
