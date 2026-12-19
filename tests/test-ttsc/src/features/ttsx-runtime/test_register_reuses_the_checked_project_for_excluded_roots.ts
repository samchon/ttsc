import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { prepareExecution } from "../../../../../packages/ttsc/src/launcher/internal/prepareExecution";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * @evidence contracts/testing.md#behavioral-verification Prepare distinct scripts through register's parking lane and count parked adoptions with the real compiler.
 * @evidence contracts/testing.md#independent-expectations Only the project is common to both requests, so only it can be adopted.
 * @evidence contracts/testing.md#distinguishing-cases A later project error must stop a third excluded script.
 * @evidence contracts/testing.md#execution-ownership TestProject owns the fixture and the trace environment is restored on exit.
 */
export function test_register_reuses_the_checked_project_for_excluded_roots(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir(
      "register-excluded-",
      path.join(TestProject.WORKSPACE_ROOT, ".cache"),
    ),
  );
  const project = path.join(root, "project");
  fs.mkdirSync(path.join(project, "node_modules"), { recursive: true });
  fs.mkdirSync(path.join(project, "src"));
  fs.mkdirSync(path.join(project, "scripts"));
  fs.writeFileSync(path.join(project, "package.json"), '{"name":"kept-use"}');
  const config = path.join(project, "tsconfig.json");
  fs.writeFileSync(
    config,
    JSON.stringify({
      compilerOptions: { module: "commonjs", strict: true, types: [] },
      include: ["src"],
    }),
  );
  fs.writeFileSync(path.join(project, "src", "index.ts"), "export {};\n");
  const source = path.join(project, "scripts", "run.ts");
  fs.writeFileSync(source, "export const answer: number = 42;\n");
  fs.symlinkSync(
    fs.realpathSync.native(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
    ),
    path.join(project, "node_modules", "typescript"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const originalTrace = process.env.TTSC_E2E_TRACE;
  try {
    const traceDir = fs.mkdtempSync(path.join(root, "trace-"));
    process.env.TTSC_E2E_TRACE = traceDir;

    const prepare = (name: string) => {
      const file = path.join(project, "scripts", name + ".ts");
      fs.writeFileSync(file, "export const value = 1;");
      return prepareExecution(file, {
        cwd: project,
        runtimeCacheKey: name,
        parkRuntimeBuilds: true,
        plugins: false,
        env: { TTSC_EXPLAIN_CACHE: "1" },
      });
    };
    const first = prepare("first");
    const second = prepare("second");
    assert.ok(fs.existsSync(first.entryFile));
    assert.ok(fs.existsSync(second.entryFile));
    const events = fs
      .readdirSync(traceDir)
      .filter((name) => name.endsWith(".jsonl"))
      .flatMap((name) =>
        fs
          .readFileSync(path.join(traceDir, name), "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line).data),
      )
      .filter((data) => data?.phase === "runtime-build-cache");
    assert.equal(
      events.filter((data) => data.outcome === "reused").length,
      1,
      JSON.stringify(events),
    );
    fs.writeFileSync(
      path.join(project, "src", "index.ts"),
      "export const broken: number = false;",
    );
    assert.throws(() => prepare("third"), /project check failed/);
  } finally {
    if (originalTrace === undefined) delete process.env.TTSC_E2E_TRACE;
    else process.env.TTSC_E2E_TRACE = originalTrace;
  }
}
