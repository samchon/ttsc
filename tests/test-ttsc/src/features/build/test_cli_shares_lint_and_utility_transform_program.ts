import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a no-emit CLI invocation can use lint and an admitted linked
 * transform in one native compiler host.
 *
 * 1. Configure the shipped lint and strip plugins in a real project.
 * 2. Check with a lint warning and confirm success and one native check.
 * 3. Reject an invalid strip configuration after reporting the same warning.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual launched CLI builds and dispatches installed Go plugin sources. It reports the lint warning on both runs and the strip configuration error on the second.
 * @evidence contracts/testing.md#independent-expectations The fixture's var declaration, lint severity, and strip pattern establish the expected findings and statuses independently of the trace.
 * @evidence contracts/testing.md#distinguishing-cases One driver Program and one native check per invocation distinguish shared execution from a successful pair of independent diagnostic hosts. A warning remains nonfatal, while the independently failing transform remains fatal.
 * @evidence contracts/testing.md#execution-ownership The runner owns the fixture and both trace directories. Each direct CLI child settles before its trace is read, and its Go cache uses the standard test process-sharing policy.
 */
export function test_cli_shares_lint_and_utility_transform_program(): void {
  const plugin = (name: string) =>
    path.join(TestProject.WORKSPACE_ROOT, "packages", name, "lib", "index.js");
  const root = TestProject.createProject({
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        plugins: ["lint", "strip"].map((name) => ({ transform: plugin(name) })),
      },
      files: ["index.ts"],
    }),
    "index.ts": "export var answer = 42;\n",
    "lint.config.json": JSON.stringify({ rules: { "no-var": "warn" } }),
    "strip.config.json": JSON.stringify({ calls: ["console.log"] }),
  });

  const check = (name: string, status: number): string => {
    const trace = path.join(root, `trace-${name}`);
    fs.mkdirSync(trace);
    const result = TestProject.spawn(TestProject.TTSC_BIN, ["check"], {
      cwd: root,
      env: { TTSC_E2E_TRACE: trace },
    });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, status, output);
    assert.equal(output.match(/\[no-var\]/g)?.length, 1, output);
    const events = fs
      .readdirSync(trace)
      .filter((file) => file.endsWith(".jsonl"))
      .flatMap((file) =>
        fs
          .readFileSync(path.join(trace, file), "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      );
    const programs = events.filter(
      ({ event }) => event === "program-construction",
    );
    assert.equal(programs.length, 1, JSON.stringify(programs));
    const checkStarts = events.filter(
      ({ event, argv, data }) =>
        event === "process-result" &&
        data?.started === true &&
        data?.origin === "spawnSyncResilient" &&
        argv?.[1] === "check",
    );
    assert.equal(checkStarts.length, 1, JSON.stringify(checkStarts));
    return output;
  };
  check("valid", 0);
  fs.writeFileSync(path.join(root, "strip.config.json"), '{"calls":[123]}');
  assert.match(check("invalid", 2), /@ttsc\/strip/);
}
