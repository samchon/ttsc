import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runExternalEmitProvenance } from "../../../../../packages/ttsc/src/compiler/internal/build/runExternalEmitProvenance";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an emit proves nothing when its premises moved or could not be read.
 *
 * A stored build is served by the owners this adapter names. If the compiler, a
 * response file or a source link changes while the build runs, or the command
 * has a layout the prediction does not know, a wrong owner would let ttsx run a
 * stale output. The build itself must still run once and keep its status.
 *
 * 1. Move the executable, a response file and a source link at each observed
 *    moment, remove a source, and end the producer early.
 * 2. Forward commands that must not be extended with a report, and answer the
 *    option query with layouts and texts the adapter cannot use.
 * 3. Give an observed host unusable source lists, and let it remove an output.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the production adapter over written sources, response files, links and an executable identity; owners, refusal reasons, arguments, status and streams are the observed results.
 * @evidence contracts/testing.md#independent-expectations Each row changes one authored premise, so the refusal it must cause is known without the adapter. A mode change leaves the executable the same file with the same bytes, and a directory link names one physical source, so both keep their proof.
 * @evidence contracts/testing.md#distinguishing-cases The same emit is proven when nothing relevant moved and refused when one premise did. Response files change before, during and after the run; refusals before the run leave the producer's arguments alone, and later ones do not.
 * @evidence contracts/testing.md#execution-ownership The option query and the producer are supplied, so no process starts. TestProject owns the files, and every row is collected before AggregateError reports failures.
 */
export function test_external_emit_provenance_refuses_what_moved_or_cannot_be_read(): void {
  const base = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-provenance-moved-"),
  );

  /** What a supplied query answers. */
  interface Answer {
    error?: Error;
    signal: NodeJS.Signals | null;
    status: number | null;
    stderr: string;
    stdout: string;
  }
  interface Row {
    name: string;

    /**
     * `owned` names the source, `none` claims nothing, `unknown` returns no
     * owners at all, and a pattern is the reason an output stays unowned.
     */
    proof: "owned" | "none" | "unknown" | RegExp;

    /** Whether the producer is asked to report; refused rows leave it alone. */
    asked: boolean;

    writes?: "observed";

    /** The whole command, `-p <config>` by default. */
    args?: (root: string) => string[];

    /** The selected executable, `compiler.mjs` by default. */
    binary?: string;

    /** Options shown beside or instead of the default layout. */
    shown?: Record<string, unknown>;

    /** Change an answer, or act at the moment it is given. */
    answer?: (
      answer: Answer,
      at: { emitted: boolean; list: boolean; root: string },
    ) => Answer;

    /** What the producer does; it writes `dist/main.js` by default. */
    emit?: (root: string) => void;

    /** Sources the Program names, `src/main.ts` by default. */
    sources?: string[];

    /** Whether the producer was ended by a signal. */
    stopped?: true;

    /** The written file, `dist/main.js` by default. */
    output?: string;
  }

  const link = (root: string, target: string): void => {
    const place = path.join(root, "linked");
    if (fs.existsSync(place))
      if (process.platform === "win32") fs.rmdirSync(place);
      else fs.unlinkSync(place);
    fs.symlinkSync(
      path.join(root, target),
      place,
      process.platform === "win32" ? "junction" : "dir",
    );
  };
  const write = (root: string): void =>
    fs.writeFileSync(path.join(root, "dist", "main.js"), "// this build\n");
  const respond = (root: string, module: string): void =>
    fs.writeFileSync(path.join(root, "flags.rsp"), `--module ${module}\n`);
  const response = (root: string): string[] => [
    "-p",
    path.join(root, "tsconfig.json"),
    "@" + path.join(root, "flags.rsp"),
  ];
  const project = (root: string, ...more: string[]): string[] => [
    "-p",
    path.join(root, "tsconfig.json"),
    ...more,
  ];
  const shows = (stdout: string) => (answer: Answer) => ({ ...answer, stdout });

  const rows: Row[] = [
    // 1. A premise moves, or the report ends early.
    { name: "still", proof: "owned", asked: true },
    {
      name: "executable-mode",
      proof: "owned",
      asked: true,
      emit: (root) => {
        write(root);
        fs.chmodSync(path.join(root, "compiler.mjs"), 0o444);
        fs.chmodSync(path.join(root, "compiler.mjs"), 0o644);
      },
    },
    {
      name: "executable-bytes",
      proof:
        /^Selected executable changed across emission: .*SHA-256 content hash changed/,
      asked: true,
      emit: (root) => {
        write(root);
        fs.writeFileSync(path.join(root, "compiler.mjs"), "// another\n");
      },
    },
    {
      name: "executable-place",
      proof:
        /^Selected executable changed across emission: .*physical path .*src.* to .*other/,
      asked: true,
      binary: "linked/main.ts",
      emit: (root) => {
        write(root);
        link(root, "other");
      },
    },
    { name: "response", proof: "owned", asked: true, args: response },
    {
      name: "response-nothing-listed",
      proof: /reported no source selection/,
      asked: true,
      args: response,
      sources: [],
    },
    {
      name: "response-before",
      proof: /^Compiler response file changed during inspection/,
      asked: false,
      args: response,
      answer: (answer, { emitted, root }) => {
        if (!emitted) respond(root, "commonjs");
        return answer;
      },
    },
    {
      name: "response-during",
      proof: /^Compiler response file changed across emission/,
      asked: true,
      args: response,
      emit: (root) => {
        write(root);
        respond(root, "commonjs");
      },
    },
    {
      name: "response-after",
      proof: /^Compiler response file changed during post-emission inspection/,
      asked: true,
      args: response,
      answer: (answer, { emitted, root }) => {
        if (emitted) respond(root, "commonjs");
        return answer;
      },
    },
    {
      name: "linked-source",
      proof: "owned",
      asked: true,
      shown: { rootDir: "linked" },
      sources: ["linked/main.ts"],
    },
    {
      name: "linked-source-moved",
      proof: /^Selected source identity changed across emission/,
      asked: false,
      writes: "observed",
      shown: { rootDir: "linked" },
      sources: ["linked/main.ts"],
      emit: (root) => {
        write(root);
        link(root, "other");
      },
    },
    {
      name: "source-removed",
      proof: /^Provenance failed during output prediction: ENOENT/,
      asked: true,
      emit: (root) => {
        write(root);
        fs.rmSync(path.join(root, "src", "main.ts"));
      },
    },
    {
      name: "marker-shared",
      proof: /is not a separate regular output file/,
      asked: true,
      sources: ["src/package.json"],
      output: "dist/package.json",
      emit: (root) =>
        fs.linkSync(
          path.join(root, "src", "package.json"),
          path.join(root, "dist", "package.json"),
        ),
    },
    {
      name: "marker-absent",
      proof: /is not a separate regular output file/,
      asked: true,
      sources: ["src/package.json"],
      output: "dist/package.json",
      emit: () => {},
    },
    {
      name: "nothing-listed",
      proof: /reported no source selection/,
      asked: true,
      sources: [],
    },
    { name: "stopped", proof: "unknown", asked: true, stopped: true },

    // 2. A command or an answer the adapter must not build on.
    {
      name: "terminal",
      proof: /terminal compiler command/,
      asked: false,
      args: (root) => project(root, "--listFilesOnly"),
    },
    {
      name: "build",
      proof: /--build/,
      asked: false,
      args: (root) => project(root, "--build"),
    },
    ...["generateTrace", "generateCpuProfile", "pprofDir"].flatMap(
      (option): Row[] => [
        {
          name: `argument-${option}`,
          proof: new RegExp(option),
          asked: false,
          args: (root) => project(root, `--${option}`, "trace"),
        },
        {
          name: `shown-${option}`,
          proof: /unsupported provenance layout/,
          asked: false,
          shown: { [option]: "trace" },
        },
      ],
    ),
    {
      name: "no-project",
      proof: /supported selected configuration directory/,
      asked: false,
      args: () => ["--strict", "true"],
    },
    {
      name: "inline-project",
      proof: /Unsupported or incomplete compiler inspection option: --project=/,
      asked: false,
      args: (root) => ["--project=" + path.join(root, "tsconfig.json")],
    },
    {
      name: "reset-project",
      proof: /supported selected configuration directory/,
      asked: false,
      args: () => ["-p", "null"],
    },
    ...[
      { outFile: "dist/bundle.js" },
      { rootDir: undefined },
      { rootDir: 1 },
      { outDir: 1 },
    ].map(
      (shown, index): Row => ({
        name: `layout-${index}`,
        proof: /unsupported provenance layout/,
        asked: false,
        shown,
      }),
    ),
    ...[
      (answer: Answer): Answer => ({ ...answer, status: 1 }),
      (answer: Answer): Answer => ({ ...answer, error: new Error("lost") }),
      shows("null"),
      shows("{}"),
      shows(JSON.stringify({ compilerOptions: [] })),
      shows(
        JSON.stringify({
          compilerOptions: { outDir: "dist", rootDir: "src" },
          references: {},
        }),
      ),
    ].map(
      (answer, index): Row => ({
        name: `answer-${index}`,
        proof: /could not return a supported effective configuration/,
        asked: false,
        answer,
      }),
    ),
    {
      name: "answer-text",
      proof: /inspection failed during effective configuration inspection/,
      asked: false,
      answer: shows("not a configuration"),
    },

    // 3. An observed host's list, and an output it takes away.
    { name: "observed", proof: "owned", asked: false, writes: "observed" },
    ...[
      (answer: Answer): Answer => ({ ...answer, signal: "SIGTERM" }),
      (answer: Answer): Answer => ({ ...answer, status: null }),
      (answer: Answer): Answer => ({ ...answer, error: new Error("lost") }),
      shows(""),
      shows("src/main.ts\n"),
    ].map(
      (change, index): Row => ({
        name: `list-${index}`,
        proof: "unknown",
        asked: false,
        writes: "observed",
        answer: (answer, { list }) => (list ? change(answer) : answer),
      }),
    ),
    {
      name: "list-suffix",
      proof: "unknown",
      asked: false,
      writes: "observed",
      sources: ["src/main.ts", "src/main.vue"],
    },
    {
      name: "output-removed",
      proof: "none",
      asked: false,
      writes: "observed",
      emit: (root) => fs.rmSync(path.join(root, "dist", "main.js")),
    },
  ];

  const failures: Error[] = [];
  for (const row of rows)
    try {
      const root = path.join(base, row.name);
      for (const folder of ["src", "other", "dist"])
        fs.mkdirSync(path.join(root, folder), { recursive: true });
      for (const [name, text] of [
        ["compiler.mjs", "// never executed\n"],
        ["tsconfig.json", "{}"],
        ["src/main.ts", "export const value = 1;\n"],
        ["src/main.vue", "<script></script>\n"],
        ["src/package.json", '{"name":"example"}'],
        ["other/main.ts", "export const value = 2;\n"],
      ] as const)
        fs.writeFileSync(path.join(root, name), text);
      if (row.name === "output-removed")
        fs.writeFileSync(path.join(root, "dist", "main.js"), "// earlier\n");
      respond(root, "esnext");
      link(root, "src");

      const args = row.args?.(root) ?? project(root);
      const sources = (row.sources ?? ["src/main.ts"]).map((file) =>
        path.join(root, file),
      );
      const output = path.join(root, row.output ?? "dist/main.js");
      const report = `TSFILE: ${output}\n`;
      const runs: (readonly string[])[] = [];
      const result = runExternalEmitProvenance({
        args,
        binary: path.join(root, row.binary ?? "compiler.mjs"),
        cwd: root,
        env: {},
        writes: row.writes,
        runProbe: (_binary, asked) => {
          const list = !asked.includes("--showConfig");
          const answer: Answer = {
            signal: null,
            status: 0,
            stderr: "",
            stdout: list
              ? sources.join("\n") + "\n"
              : JSON.stringify({
                  compilerOptions: {
                    outDir: "dist",
                    rootDir: "src",
                    ...row.shown,
                  },
                }),
          };
          return {
            error: undefined,
            ...(row.answer?.(answer, {
              emitted: runs.length !== 0,
              list,
              root,
            }) ?? answer),
          };
        },
        run: (actual) => {
          runs.push([...actual]);
          (row.emit ?? write)(root);
          return {
            completedNormally: row.stopped !== true,
            result: {
              diagnostics: [],
              status: 7,
              stderr: "kept",
              stdout:
                row.writes === "observed"
                  ? "host output\n"
                  : (row.asked
                      ? sources.map((source) => source + "\n").join("")
                      : "") + report,
            },
          };
        },
      });

      assert.deepEqual(runs, [
        row.asked
          ? [...args, "--listFiles", "true", "--listEmittedFiles", "true"]
          : args,
      ]);
      assert.equal(result.status, 7);
      assert.equal(result.stderr, "kept");
      assert.equal(
        result.stdout,
        row.writes === "observed" ? "host output\n" : report,
      );
      if (row.proof === "unknown") {
        assert.equal(result.emittedSources, undefined);
        assert.equal(result.emittedSourceProofFailures, undefined);
      } else if (row.proof instanceof RegExp) {
        assert.deepEqual({ ...result.emittedSources }, { [output]: [] });
        assert.match(
          result.emittedSourceProofFailures?.[output] ?? "",
          row.proof,
        );
      } else {
        assert.deepEqual(
          { ...result.emittedSources },
          row.proof === "none"
            ? {}
            : { [output]: [path.join(root, "src", "main.ts")] },
        );
        assert.equal(result.emittedSourceProofFailures, undefined);
      }
    } catch (error) {
      failures.push(new Error(row.name, { cause: error }));
    }
  if (failures.length !== 0)
    throw new AggregateError(failures, "premises of an external emit");
}
