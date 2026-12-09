import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { packageManifestProjection } from "../../../../../packages/ttsc/src/compiler/internal/input/packageManifestProjection";
import { resolveTsgo } from "../../../../../packages/ttsc/src/compiler/internal/resolveTsgo";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a recorded project still holds after an edit to a manifest
 * member the compiler never reads, and moves after an edit to one it reads.
 *
 * Every `package.json` the compiler read was proven by its whole text, so
 * editing the project's `scripts` rebuilt the whole project on the next ttsx
 * run (11.5 s for 6000 modules).
 *
 * 1. Record a project that imports a dependency from the workspace tsc's own
 *    trace, with the projections of the manifests it read.
 * 2. Edit `scripts` of the project's manifest and `description` of the
 *    dependency's: the replay holds, and without the projections it moves.
 * 3. Edit the project's `type` and the dependency's `exports`: the replay moves
 *    and names that manifest.
 * 4. Edit the project's `typescript`: the replay moves only when the workspace
 *    compiler is a 7.1 one, the only line whose decoder reads it.
 *
 * @evidence contracts/testing.md#behavioral-verification The real installed compiler produces the trace, and the production recorder and replay judge real edits on disk.
 * @evidence contracts/testing.md#independent-expectations Which members matter follows the pinned compiler's manifest fields for the workspace compiler's own line, written literally; the recorded projection is compared with the projection of the bytes the test wrote.
 * @evidence contracts/testing.md#distinguishing-cases Unread members in the project's and in a dependency's manifest hold, the same edits without projections move, read members in each move, and a member only the other line reads holds.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary project below the checkout's ignored `.cache` and runs the workspace's TypeScript-Go compiler; no ttsc host or plugin runs.
 */
export function test_compilertraceobservations_hold_a_manifest_edit_the_compiler_never_reads(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir(
      "ttsc-trace-manifests-",
      path.join(TestProject.WORKSPACE_ROOT, ".cache"),
    ),
  );
  const compiler = resolveTsgo({ cwd: TestProject.WORKSPACE_ROOT });
  const tsc = compiler.binary;
  // The workspace compiler's line, read from its own version.
  const line = /^7\.1\./.test(compiler.version) ? "7.1" : "7.0";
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
      scripts: { start: "ttsx src/main.ts" },
    });
    const dependency = write(
      path.join(root, "node_modules", "dep", "package.json"),
      {
        name: "dep",
        version: "1.0.0",
        description: "a dependency",
        exports: { ".": { types: "./index.d.ts", default: "./index.js" } },
      },
    );
    write(
      path.join(root, "node_modules", "dep", "index.d.ts"),
      "export declare const dep: number;\n",
    );
    write(
      path.join(root, "src", "main.ts"),
      'import { dep } from "dep";\nexport const main = dep;\n',
    );
    const config = write(path.join(root, "tsconfig.json"), {
      compilerOptions: {
        module: "nodenext",
        target: "es2022",
        noEmit: true,
        types: [],
      },
      include: ["src"],
    });
    const trace = spawnSync(
      tsc,
      ["-p", config, "--listFilesOnly", "true", "--traceResolution", "true"],
      { cwd: root, encoding: "utf8" },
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
          manifestLine: line,
        });
      } finally {
        recording.close();
      }
    })();
    assert.ok(observations !== undefined);
    for (const file of [manifest, dependency]) {
      assert.equal(observations[file]?.readFile?.ok, true, file);
      assert.equal(
        manifests[file],
        packageManifestProjection(fs.readFileSync(file), line),
        file,
      );
    }

    const replay = (withManifests: boolean): string | undefined => {
      const contents = session();
      try {
        return RuntimeInputProof.replay(
          observations,
          path.join(root, "private-emit"),
          contents,
          [],
          withManifests ? manifests : undefined,
        );
      } finally {
        contents.close();
      }
    };
    const edit = (file: string, change: Record<string, unknown>) => {
      const before = fs.readFileSync(file, "utf8");
      write(file, { ...JSON.parse(before), ...change });
      return () => fs.writeFileSync(file, before);
    };
    assert.equal(replay(true), undefined);

    for (const [file, change] of [
      [manifest, { scripts: { start: "node lib/main.js" } }],
      [dependency, { description: "edited" }],
    ] as const) {
      const restore = edit(file, change);
      try {
        assert.equal(replay(true), undefined, file);
        assert.equal(replay(false), file);
      } finally {
        restore();
      }
    }
    for (const [file, change] of [
      [manifest, { type: "module" }],
      [dependency, { exports: { ".": "./index.js" } }],
    ] as const) {
      const restore = edit(file, change);
      try {
        assert.equal(replay(true), file);
      } finally {
        restore();
      }
    }
    // Only a 7.1 compiler reads a content mapper from `typescript`.
    const restore = edit(manifest, {
      typescript: { contentMapper: "./mapper.js" },
    });
    try {
      assert.equal(replay(true), line === "7.1" ? manifest : undefined);
    } finally {
      restore();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
