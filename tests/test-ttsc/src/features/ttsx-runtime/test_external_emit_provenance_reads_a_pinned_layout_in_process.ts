import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runExternalEmitProvenance } from "../../../../../packages/ttsc/src/compiler/internal/build/runExternalEmitProvenance";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import type { ITtscParsedProjectConfig } from "../../../../../packages/ttsc/src/structures/internal/ITtscParsedProjectConfig";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a command that fixes its output directory and root is proven the
 * same from ttsc's own reading of the config as from a compiler's answer.
 *
 * Every runtime build fixes both, and still started `tsc --showConfig` before
 * its compile (samchon/ttsc#2203). The two readings must admit and refuse the
 * same outputs, or a cheaper build would serve another file.
 *
 * 1. Prove inherited, overridden and forwarded layouts, once with the supplied
 *    config and once with the answer a compiler gives to `--showConfig`.
 * 2. Refuse a reset root and an explained Program in both, before the emit.
 * 3. Fail the emit over a valid and over an invalid config. Only that failure asks
 *    the compiler, and only the valid config keeps its proof.
 * 4. List a declaration next to the sole writer of its matching script (#3549).
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the production adapter with the actual config reader over written configs and with a supplied `--showConfig` answer; emitted ownership, displayed output and the number of queries are the observed results.
 * @evidence contracts/testing.md#independent-expectations Each row's owners follow from its authored sources and TypeScript's naming rule: `preserve` keeps `.jsx`, every other mode writes `.js`. Each supplied answer states what TypeScript shows for the row's config and arguments.
 * @evidence contracts/testing.md#distinguishing-cases An inherited upper-case mode under a `${configDir}` root, an override with a displayed listing, a response file, a null root, `explainFiles`, a type error and an unknown option each separate one rule. Paths on the command line are relative to a working directory other than the config's.
 * @evidence contracts/testing.md#execution-ownership TestProject owns the temporary projects. The emitting run and the option query are supplied, so no process starts; the runtime E2E batch owns the real compiler's answer.
 */
export function test_external_emit_provenance_reads_a_pinned_layout_in_process(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-provenance-pinned-"),
  );
  const write = (name: string, text: string): void => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  write(
    "preset/base.json",
    JSON.stringify({
      compilerOptions: {
        jsx: "PRESERVE",
        module: "ESNext",
        moduleResolution: "bundler",
        noLib: true,
        rootDir: "${configDir}/src",
        target: "ES2022",
        types: [],
      },
    }),
  );
  write("flags.rsp", "--jsx react\n");
  write("supplied-probe.mjs", "// supplied probe identity; never executed\n");
  const binary = path.join(root, "supplied-probe.mjs");

  interface Row {
    /** Names the row's own project directory. */
    name: string;

    /** Options the project declares over the inherited ones. */
    own?: Record<string, unknown>;

    /** What the compiler shows beside the layout; null refuses the config. */
    shown: Record<string, unknown> | null;

    /** Arguments after the pinned layout. */
    args?: string[];

    /** Status of the supplied emitting run. */
    status?: number;

    /** The name `view.tsx` is emitted under. */
    view: "view.js" | "view.jsx";

    /** Whether every write gets its owner. */
    proved: boolean;

    /** Whether the project displays its own file listing. */
    listed?: boolean;

    /** Option queries when the caller supplies the config. */
    queries: 0 | 1;
  }
  const rows: Row[] = [
    {
      name: "declaration basenames",
      shown: { jsx: "react" },
      args: ["--jsx", "react"],
      view: "view.js",
      proved: true,
      queries: 0,
    },
    {
      name: "inherited",
      shown: { jsx: "preserve" },
      view: "view.jsx",
      proved: true,
      queries: 0,
    },
    {
      name: "overridden",
      own: { emitDeclarationOnly: true, jsx: "React", listFiles: true },
      shown: { emitDeclarationOnly: false, jsx: "react" },
      args: ["--emitDeclarationOnly", "false"],
      view: "view.js",
      proved: true,
      listed: true,
      queries: 0,
    },
    {
      name: "response",
      shown: { jsx: "react" },
      args: ["@flags.rsp"],
      view: "view.js",
      proved: true,
      queries: 1,
    },
    {
      name: "reset",
      shown: { jsx: "preserve", rootDir: undefined },
      args: ["--rootDir", "null"],
      view: "view.jsx",
      proved: false,
      queries: 0,
    },
    {
      name: "explained",
      own: { explainFiles: true },
      shown: { explainFiles: true, jsx: "preserve" },
      view: "view.jsx",
      proved: false,
      queries: 0,
    },
    {
      name: "failing",
      shown: { jsx: "preserve" },
      status: 2,
      view: "view.jsx",
      proved: true,
      queries: 1,
    },
    {
      name: "invalid",
      own: { unknownOption: true },
      shown: null,
      status: 2,
      view: "view.jsx",
      proved: false,
      queries: 1,
    },
  ];

  const failures: Error[] = [];
  for (const row of rows)
    try {
      const config = `${row.name}/tsconfig.json`;
      write(
        config,
        JSON.stringify({
          extends: "../preset/base.json",
          compilerOptions: row.own ?? {},
          include: ["src"],
        }),
      );
      write(`${row.name}/src/main.ts`, "export const value = 1;\n");
      write(`${row.name}/src/view.tsx`, "export const view = 1;\n");
      const sources = ["main.ts", "view.tsx"].map((name) =>
        path.join(root, row.name, "src", name),
      );
      const outputs = ["main.js", row.view].map((name) =>
        path.join(root, "out", row.name, name),
      );
      if (row.name === "declaration basenames") {
        const names = ["Widget.D.ts", "sheet.d.css.tsx", "sheet.d.css.ts"];
        for (const name of names) {
          write(`${row.name}/src/${name}`, "export {};\n");
          sources.push(path.join(root, row.name, "src", name));
        }
        outputs.push(
          path.join(root, "out", row.name, "Widget.D.js"),
          path.join(root, "out", row.name, "sheet.d.css.js"),
        );
      }
      const prove = (project?: ITtscParsedProjectConfig) => {
        let queries = 0;
        const { emittedSources, emittedSourceProofFailures, stdout } =
          runExternalEmitProvenance({
            args: [
              "-p",
              config,
              "--rootDir",
              `${row.name}/src`,
              "--outDir",
              `out/${row.name}`,
              "--listEmittedFiles",
              ...(row.args ?? []),
            ],
            binary,
            cwd: root,
            env: process.env,
            listsFiles: row.listed,
            project,
            runProbe: (_binary, args) => {
              queries++;
              assert.equal(args.at(-1), "--showConfig");
              return {
                signal: null,
                status: row.shown === null ? 1 : 0,
                stderr: "",
                stdout: JSON.stringify({
                  compilerOptions: {
                    rootDir: "./src",
                    outDir: `../out/${row.name}`,
                    ...row.shown,
                  },
                }),
              };
            },
            run: (args) => ({
              completedNormally: true,
              result: {
                diagnostics: [],
                status: row.status ?? 0,
                stderr: "",
                stdout: [
                  ...(row.listed || args.includes("--listFiles")
                    ? sources
                    : []),
                  ...outputs.map((output) => `TSFILE: ${output}`),
                  "",
                ].join("\n"),
              },
            }),
          });
        return {
          queries,
          proof: {
            owners: { ...emittedSources },
            refused: Object.keys(emittedSourceProofFailures ?? {}),
            stdout,
          },
        };
      };

      const asked = prove();
      const read = prove(readProjectConfig({ cwd: root, tsconfig: config }));
      const expected = {
        owners: Object.fromEntries(
          outputs.map((output, index) => [
            output,
            row.proved ? [sources[index]!] : [],
          ]),
        ),
        refused: row.proved ? [] : outputs,
        stdout: [
          ...(row.listed ? sources : []),
          ...outputs.map((output) => `TSFILE: ${output}`),
          "",
        ].join("\n"),
      };
      assert.deepEqual(asked, { queries: 1, proof: expected });
      assert.deepEqual(read, { queries: row.queries, proof: expected });
    } catch (error) {
      failures.push(new Error(row.name, { cause: error }));
    }
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "a pinned layout read in process and by the compiler",
    );
}
