import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { resolveTsgo } from "../../../../../packages/ttsc/src/compiler/internal/resolveTsgo";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a `package.json` the Program imports as a JSON module is proven
 * by its whole text, not by the members the compiler reads as package
 * metadata.
 *
 * The manifest projection was recorded for every file named `package.json`. One
 * imported with `resolveJsonModule` is a Program member whose whole content is
 * type-checked and emitted, so deleting its `description`, which the code
 * reads, made the compiler fail while the replay still held the stored build,
 * and ttsx ran stale output.
 *
 * 1. Record a project that imports its own manifest from the workspace tsc's
 *    trace, with the projections of the manifests it read.
 * 2. The imported manifest is a listed file and gets no projection.
 * 3. Delete `description`: the compiler now fails, and the replay moves and names
 *    that manifest.
 *
 * @evidence contracts/testing.md#behavioral-verification The real installed compiler produces the trace and judges the edit, and the production recorder and replay judge the same edit on disk.
 * @evidence contracts/testing.md#independent-expectations The compiler's own exit status after the edit establishes that the edit changes the compile; the replay must agree with it.
 * @evidence contracts/testing.md#distinguishing-cases `description` is a member the compiler never reads as package metadata, so only a manifest proven by its whole text moves; a recorder that projected the imported manifest holds.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary project below the checkout's ignored `.cache` and runs the workspace's TypeScript-Go compiler; no ttsc host or plugin runs.
 */
export function test_compilertraceobservations_prove_an_imported_manifest_by_its_whole_text(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir(
      "ttsc-trace-imported-manifest-",
      path.join(TestProject.WORKSPACE_ROOT, ".cache"),
    ),
  );
  const compiler = resolveTsgo({ cwd: TestProject.WORKSPACE_ROOT });
  const tsc = compiler.binary;
  assert.match(compiler.version, /^7\.[01]\./);
  try {
    const write = (file: string, value: unknown): string => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(
        file,
        typeof value === "string" ? value : JSON.stringify(value, null, 2),
      );
      return file;
    };
    const manifest = write(path.join(root, "package.json"), {
      name: "app",
      type: "commonjs",
      description: "an application",
      scripts: { start: "ttsx src/main.ts" },
    });
    write(
      path.join(root, "src", "main.ts"),
      'import pkg = require("../package.json");\nexport const description: string = pkg.description;\n',
    );
    const config = write(path.join(root, "tsconfig.json"), {
      compilerOptions: {
        module: "nodenext",
        target: "es2022",
        resolveJsonModule: true,
        noEmit: true,
        types: [],
      },
      include: ["src"],
    });
    const compile = (...flags: string[]) =>
      spawnSync(tsc, ["-p", config, ...flags], { cwd: root, encoding: "utf8" });
    const trace = compile(
      "--listFilesOnly",
      "true",
      "--traceResolution",
      "true",
    );
    assert.equal(trace.status, 0, trace.stdout + trace.stderr);
    const session = () =>
      RuntimeInputContents.open(config, undefined, RuntimeInputProof.textCodec);
    const manifests: Record<string, string> = {};
    const recording = session();
    const observations = (() => {
      try {
        return CompilerTraceObservations.observe({
          output: trace.stdout,
          configPaths: [config],
          configInputs: [],
          compilerArgs: [],
          contents: recording,
          manifests,
          // The workspace compiler's line, read from its own version.
          manifestLine: /^7\.1\./.test(compiler.version) ? "7.1" : "7.0",
        });
      } finally {
        recording.close();
      }
    })();
    assert.ok(observations !== undefined);
    assert.ok(
      trace.stdout
        .split(/\r?\n/)
        .some((line) => path.resolve(line) === manifest),
      "the Program lists the imported manifest",
    );
    assert.equal(observations[manifest]?.readFile?.ok, true);
    assert.equal(manifests[manifest], undefined);

    const replay = (): string | undefined => {
      const contents = session();
      try {
        return RuntimeInputProof.replay(
          observations,
          path.join(root, "private-emit"),
          contents,
          [],
          manifests,
        );
      } finally {
        contents.close();
      }
    };
    assert.equal(replay(), undefined);
    const { description: _, ...edited } = JSON.parse(
      fs.readFileSync(manifest, "utf8"),
    );
    write(manifest, edited);
    assert.notEqual(compile().status, 0, "the compiler reads the edit");
    assert.equal(replay(), manifest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
