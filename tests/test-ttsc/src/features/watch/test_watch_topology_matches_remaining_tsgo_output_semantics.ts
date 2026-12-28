import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies a watch takes a declared file for a build's own output only where
 * the compiler would write it: build info beside the config also under
 * `outFile`, declarations only once `declaration` is on, and `.js` for a `.jsx`
 * source unless JSX is preserved.
 *
 * An output that is reported rebuilds after every build. An input taken for an
 * output is never rebuilt for.
 *
 * 1. Author one project per row: its options, its source and the files that exist
 *    before the watch.
 * 2. Declare each file as the input of a plugin, and write it.
 * 3. Require silence for an output and the literal report for any other file.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology reads each project's config and answers each write through its public reports.
 * @evidence contracts/testing.md#independent-expectations The names follow the pinned compiler: build info takes the name of the config, a declaration needs `declaration`, and `.jsx` becomes `.js` outside `preserve`. Every report is written out.
 * @evidence contracts/testing.md#distinguishing-cases Each output stands beside a file that differs in one name or one option and must be reported.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the members and the file events, and owns its folders. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_matches_remaining_tsgo_output_semantics(): Promise<void> {
  const ledger = new TestFailureLedger();
  const rows: {
    name: string;
    compilerOptions: Record<string, unknown>;
    passthrough?: string[];
    /** The one source; `src/main.ts` unless the row is about another kind. */
    source?: string;
    /** What an earlier build or a user left. */
    existing?: string[];
    /** Each declared file, and what its write reports beside its path. */
    writes: [file: string, report: Partial<WatchInputChange> | undefined][];
  }[] = [
    {
      name: "outFile and incremental",
      compilerOptions: {
        incremental: true,
        module: "amd",
        outFile: "dist/bundle.js",
      },
      writes: [
        ["tsconfig.tsbuildinfo", undefined],
        ["dist/bundle.tsbuildinfo", {}],
      ],
    },
    {
      name: "emitDeclarationOnly alone",
      compilerOptions: {},
      passthrough: ["-EMITDECLARATIONONLY"],
      writes: [["src/main.d.ts", { invalidate: true }]],
    },
    {
      name: "emitDeclarationOnly with declaration",
      compilerOptions: {},
      passthrough: ["-d", "-emitDeclarationOnly"],
      existing: ["src/main.d.ts"],
      writes: [["src/main.d.ts", undefined]],
    },
    {
      name: "JSX that becomes JavaScript",
      compilerOptions: { allowJs: true, jsx: "react" },
      source: "src/input.jsx",
      writes: [["src/input.js", undefined]],
    },
    {
      name: "JSX that is preserved",
      compilerOptions: { allowJs: true, jsx: "react" },
      passthrough: ["--jsx", "preserve"],
      source: "src/input.jsx",
      existing: ["src/input.js"],
      writes: [["src/input.js", {}]],
    },
  ];
  for (const row of rows)
    await ledger.rowAsync(row.name, async () => {
      const root = TestProject.physicalPath(
        TestProject.tmpdir("ttsc-tsgo-output-semantics-"),
      );
      const source = row.source ?? "src/main.ts";
      fs.mkdirSync(path.join(root, "src"));
      for (const file of [source, ...(row.existing ?? [])])
        fs.writeFileSync(path.join(root, file), "export {};\n");
      fs.writeFileSync(
        path.join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: row.compilerOptions,
          files: [source],
        }),
      );
      const member = path.join(root, source);
      const watch = new AuthoredTopology(root, () => [member], {
        emit: true,
        passthrough: row.passthrough,
      });
      try {
        watch.topology.refresh(false);
        for (const [name, report] of row.writes) {
          const file = path.join(root, name);
          watch.declare([file]);
          assert.deepEqual(
            await watch.edit(file, "export const written = 1;\n"),
            report === undefined
              ? []
              : [{ kind: "project", path: file, ...report }],
            name,
          );
        }
      } finally {
        watch.close();
      }
    });
  ledger.throwIfFailed("a watch misjudged an output");
}
