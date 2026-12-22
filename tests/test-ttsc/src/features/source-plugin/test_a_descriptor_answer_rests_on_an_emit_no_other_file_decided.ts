import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DescriptorEmitIndependence } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DescriptorEmitIndependence";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a descriptor's emit counts as proven only when the compiler
 * writes the same text without any other file.
 *
 * An imported `const enum` leaves its value in the importing file and no trace
 * of its own file, so an answer kept by its records would outlive a change of
 * the enum.
 *
 * 1. Judge served texts against authored emits alone, one difference at a time,
 *    and count the compiles.
 * 2. Prepare the second compile and read back the config it is given.
 * 3. Return outputs for some of its sources, and list sources of two volumes.
 *
 * @evidence contracts/testing.md#behavioral-verification The real comparison and the real config, arguments and output lookup run; only the compiler is a function of the case.
 * @evidence contracts/testing.md#independent-expectations Each verdict is authored beside its texts, and the expected options are literals.
 * @evidence contracts/testing.md#distinguishing-cases Every refusal differs in one fact from an accepted row, and a renamed source-map comment stays accepted.
 * @evidence contracts/testing.md#execution-ownership One unit owns its folder and starts no process.
 */
export function test_a_descriptor_answer_rests_on_an_emit_no_other_file_decided(): void {
  // 1. The verdict.
  const text = "exports.name = 1;\n";
  const map = (name: string): string => `//# sourceMappingURL=${name}.map`;
  const rows: {
    name: string;
    served: Record<string, string | null>;
    alone: Record<string, string>;
    unowned?: string;
    holds: boolean;
    compiles: string[];
  }[] = [
    {
      name: "equal texts",
      served: { "a/one": text, "a/two": text, "b/one": text },
      alone: { "a/one": text, "a/two": text, "b/one": text },
      holds: true,
      compiles: ["a: a/one a/two", "b: b/one"],
    },
    {
      name: "another source map",
      served: { "a/one": text + map("served") },
      alone: { "a/one": text + map("alone") + "\n" },
      holds: true,
      compiles: ["a: a/one"],
    },
    {
      name: "a map comment that is not the last line",
      served: { "a/one": `${map("served")}\n${text}` },
      alone: { "a/one": `${map("alone")}\n${text}` },
      holds: false,
      compiles: ["a: a/one"],
    },
    {
      name: "an inlined value",
      served: { "a/one": "exports.name = 1 /* Kind.One */;\n" },
      alone: { "a/one": "exports.name = kinds_1.Kind.One;\n" },
      holds: false,
      compiles: ["a: a/one"],
    },
    {
      name: "a difference in the second source ends the work",
      served: { "a/one": text, "a/two": text, "b/one": text },
      alone: { "a/one": text, "a/two": "", "b/one": text },
      holds: false,
      compiles: ["a: a/one a/two"],
    },
    {
      name: "a missing output",
      served: { "a/one": text },
      alone: {},
      holds: false,
      compiles: ["a: a/one"],
    },
    {
      name: "two texts of one source",
      served: { "a/one": null },
      alone: { "a/one": text },
      holds: false,
      compiles: [],
    },
    {
      name: "a source without a project",
      served: { "a/one": text, "b/one": text },
      alone: { "a/one": text, "b/one": text },
      unowned: "b/one",
      holds: false,
      compiles: [],
    },
  ];
  for (const row of rows) {
    const compiles: string[] = [];
    assert.equal(
      DescriptorEmitIndependence.holds(
        new Map(Object.entries(row.served)),
        (source) => (source === row.unowned ? null : source.split("/")[0]!),
        (tsconfig, sources) => {
          compiles.push(`${tsconfig}: ${sources.join(" ")}`);
          return new Map(Object.entries(row.alone));
        },
      ),
      row.holds,
      row.name,
    );
    assert.deepEqual(compiles, row.compiles, row.name);
  }

  // 2. The compile reads the listed sources alone and writes only below its
  // folder, whatever the project asks.
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-emit-alone-"),
  );
  const directory = path.join(root, "alone");
  fs.mkdirSync(directory);
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({
      compilerOptions: {
        composite: true,
        declarationDir: "types",
        isolatedDeclarations: true,
        lib: ["es2022"],
        noEmitOnError: true,
        outDir: "lib",
        target: "esnext",
        tsBuildInfoFile: "lib/info",
        types: ["node"],
      },
      include: ["src"],
    }),
  );
  const slashes = (file: string): string => file.replaceAll("\\", "/");
  const sources = ["one.ts", "two.tsx", "three.mts", "four.cts", "lost.ts"].map(
    (name) => path.join(root, name),
  );
  const volume = path.parse(root).root;
  const output = (name: string): string =>
    path.join(directory, "emit", path.relative(volume, root), name);
  const commands: (readonly string[])[] = [];
  const emitted = DescriptorEmitIndependence.emitAlone({
    directory,
    tsconfig,
    sources,
    compile: (args) => {
      commands.push(args);
      fs.mkdirSync(path.dirname(output("one.js")), { recursive: true });
      for (const name of ["one.js", "two.js", "three.mjs", "four.cjs"])
        fs.writeFileSync(output(name), name);
    },
  });
  const config = path.join(directory, "tsconfig.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(config, "utf8")), {
    extends: slashes(tsconfig),
    compilerOptions: {
      composite: false,
      declaration: false,
      declarationDir: null,
      declarationMap: false,
      incremental: false,
      isolatedDeclarations: false,
      lib: null,
      noEmitOnError: false,
      noLib: true,
      noResolve: true,
      outFile: null,
      rootDir: slashes(volume),
      tsBuildInfoFile: null,
      types: [],
    },
    exclude: [],
    files: sources.map(slashes),
    include: [],
  });
  assert.equal(commands.length, 1);
  const args = commands[0]!;
  assert.deepEqual(args.slice(0, 2), ["-p", config]);
  assert.deepEqual(args.slice(-2), ["--outDir", path.join(directory, "emit")]);
  // The served emit was lowered for Node; so is the one it is compared with.
  assert.equal(args[args.indexOf("--target") + 1], "es2025");
  assert.ok(!args.includes("--lib"), "no library comes back by the arguments");

  // 3. What was not written is absent, and two volumes are not compiled.
  assert.deepEqual(
    [...emitted],
    ["one.js", "two.js", "three.mjs", "four.cjs"].map((name, index) => [
      sources[index],
      name,
    ]),
  );
  for (const listed of [[], [sources[0]!, "elsewhere.ts"]])
    assert.equal(
      DescriptorEmitIndependence.emitAlone({
        directory,
        tsconfig,
        sources: listed,
        compile: () => assert.fail("nothing to compile"),
      }).size,
      0,
    );
}
