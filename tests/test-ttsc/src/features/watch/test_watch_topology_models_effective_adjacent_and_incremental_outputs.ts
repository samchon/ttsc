import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies a watch judges what a build writes by the options that take effect,
 * after the config, the launcher and the compiler's arguments are joined.
 *
 * Each source of options can overrule another: a later argument its earlier
 * one, `--emit` a config that withholds JavaScript, and a file that is built
 * alone keeps every product but its copy private. An output judged by one
 * source alone rebuilds after every build, or hides an input for good.
 *
 * 1. Author one project per row, with its options, its members and the files that
 *    exist before the watch.
 * 2. Declare each file as the input of a plugin, and write it.
 * 3. Require silence for an output, and a report for a file that these options do
 *    not produce.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology joins config, launcher options, arguments and response files, and answers each write through its public reports.
 * @evidence contracts/testing.md#independent-expectations Each row states by hand which path the pinned compiler or the launcher's copy writes under its options.
 * @evidence contracts/testing.md#distinguishing-cases An output and a file that is none stand side by side under equal options, or one path stands under options that differ in one word. The spellings cover one dash, other letter case, short names and a nested response file (samchon/ttsc#3495).
 * @evidence contracts/testing.md#execution-ownership The unit supplies the members and the file events, and owns its folders. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_models_effective_adjacent_and_incremental_outputs(): Promise<void> {
  const ledger = new TestFailureLedger();
  const external = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-external-javascript-output-"),
  );
  const rows: {
    name: string;
    compilerOptions?: Record<string, unknown>;
    emit?: boolean;
    outDir?: string;
    passthrough?: string[];
    /** The files that the launcher builds alone. */
    positional?: string[];
    /** The project's files, and the members of its Program. */
    sources?: string[];
    /** What an earlier build or a user left. */
    existing?: string[];
    /** The content of `inner.rsp`, which `outer.rsp` names. */
    response?: string;
    /** Declared in place of the written file. */
    glob?: string;
    writes: [file: string, reported: boolean][];
  }[] = [
    {
      name: "a file built alone against a config without JavaScript",
      compilerOptions: { emitDeclarationOnly: true },
      positional: ["src/main.ts"],
      writes: [
        ["src/main.js", false],
        ["src/main.d.ts", true],
      ],
    },
    {
      name: "build info under noEmit",
      compilerOptions: { incremental: true, noEmit: true },
      emit: false,
      writes: [["tsconfig.tsbuildinfo", false]],
    },
    {
      name: "the last of two spellings of declaration turns it on",
      passthrough: ["--DECLARATION", "false", "-D", "-DECLARATIONDIR", "types"],
      glob: "types/**/*.d.ts",
      writes: [["types/main.d.ts", false]],
    },
    {
      name: "the last of two spellings of declaration turns it off",
      passthrough: ["-d", "--DECLARATION", "false", "-declarationDir", "types"],
      writes: [["types/main.d.ts", true]],
    },
    {
      name: "declarations alone",
      passthrough: ["-d", "-EMITDECLARATIONONLY"],
      existing: ["src/main.d.ts", "src/main.js"],
      writes: [
        ["src/main.d.ts", false],
        ["src/main.js", true],
      ],
    },
    {
      name: "the copy of a file built alone lies in the launcher's directory",
      outDir: "launcher-output",
      passthrough: ["-OUTDIR", "passthrough-output"],
      positional: ["src/main.ts"],
      writes: [
        ["passthrough-output/main.js", true],
        ["launcher-output/src/main.js", false],
      ],
    },
    {
      name: "JSX for React Native",
      passthrough: ["-JSX", "react-native"],
      positional: ["src/view.tsx"],
      existing: ["src/view.tsx"],
      writes: [
        ["src/view.js", false],
        ["src/view.jsx", true],
      ],
    },
    {
      name: "the declaration of a script outside the project",
      compilerOptions: {
        allowJs: true,
        declaration: true,
        emitDeclarationOnly: true,
      },
      sources: [path.join(external, "input.js")],
      writes: [[path.join(external, "input.d.ts"), false]],
    },
    // A nested response file decides about the copy. The private products of a
    // build without JavaScript are no output of the project (#3495).
    ...(
      [
        [
          "--jsx preserve",
          [
            ["src/view.jsx", false],
            ["src/view.js", true],
          ],
        ],
        ["--noEmit", [["src/view.js", true]]],
        ["--emitDeclarationOnly", [["src/view.js", true]]],
      ] as [string, [string, boolean][]][]
    ).map(([response, writes]) => ({
      name: `a response file with ${response}`,
      passthrough: ["@outer.rsp"],
      positional: ["src/view.tsx"],
      response,
      sources: ["src/view.tsx"],
      existing: ["src/view.js", "src/view.jsx"],
      writes,
    })),
  ];
  for (const row of rows)
    await ledger.rowAsync(row.name, async () => {
      const root = TestProject.physicalPath(
        TestProject.tmpdir("ttsc-effective-watch-outputs-"),
      );
      const sources = row.sources ?? ["src/main.ts"];
      fs.mkdirSync(path.join(root, "src"));
      for (const file of [...sources, ...(row.existing ?? [])])
        fs.writeFileSync(path.resolve(root, file), "export {};\n");
      if (row.response !== undefined) {
        fs.writeFileSync(path.join(root, "outer.rsp"), "@inner.rsp\n");
        fs.writeFileSync(path.join(root, "inner.rsp"), `${row.response}\n`);
      }
      fs.writeFileSync(
        path.join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: row.compilerOptions,
          files: sources,
        }),
      );
      const watch = new AuthoredTopology(
        root,
        () => sources.map((file) => path.resolve(root, file)),
        {
          emit: row.emit ?? true,
          files: row.positional ?? [],
          outDir: row.outDir,
          passthrough: row.passthrough,
        },
      );
      try {
        watch.topology.refresh(false);
        for (const [name, reported] of row.writes) {
          const file = path.resolve(root, name);
          if (row.glob === undefined) watch.declare([file]);
          else watch.declare([], [path.join(root, row.glob)]);
          const changes = await watch.edit(file, "export const written = 1;\n");
          if (reported)
            assert.ok(
              changes.some((change) => change.kind === "project"),
              `${name} was taken for an output`,
            );
          else assert.deepEqual(changes, [], name);
        }
      } finally {
        watch.close();
      }
    });
  ledger.throwIfFailed("a watch judged an output by the wrong options");
}
