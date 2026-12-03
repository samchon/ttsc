import { TestLint, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { TestUtilityPlugins } from "../../internal/ttsc/internal/TestUtilityPlugins";

/**
 * Verifies installed check, fix and format select their typed config inputs.
 *
 * 1. Configure the demo's marker rule next to a builtin fixable error.
 * 2. Forward strict and require exact contributor, builtin and type findings.
 * 3. Change the marker option and require a warm fix with exact rewritten bytes.
 * 4. Select typed format-only options and check the final disk bytes.
 *
 * @evidence contracts/testing.md#behavioral-verification The installed CLI selects lint through its dependency marker, evaluates lint.config.ts, builds the demo Go contributor and reports XXX. The later fix reuses the native producer, reports YYY after only its typed helper changes, then format publishes the pure typed prefer-never option.
 * @evidence contracts/testing.md#independent-expectations Literal fixture lines prescribe the XXX warning and no-var error, then the YYY warning. TypeScript's strict-null rule requires TS18047. Literal complete output includes just the authorized fix and format changes.
 * @evidence contracts/testing.md#distinguishing-cases The default TODO, previously enabled XXX, and changed YYY outcomes distinguish stale config from correct binary reuse. The opt-in strict diagnostic and subsequent permissive success check option forwarding. Fix versus format-only output distinguishes the two write policies.
 * @evidence contracts/testing.md#execution-ownership The utility boundary registers this scenario over an installed launcher. It runs the actual three CLI entry points and their native diagnostic and write results.
 * @evidence contracts/e2e.md#necessary-boundary Direct rule tests cannot detect broken typed config acquisition, native contributor registration or published fix writes from the CLI.
 * @evidence contracts/e2e.md#shared-execution The commands share one consumer and equivalent plugin build inputs. Configured options and effects differ. The cold build announcement and warm absences test the boundary's build decision.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The boundary allocates a private child of the installed consumer. Check must leave its source unchanged and fix may edit only that child. The plugin cache retains keys for its measured source and toolchain.
 * @evidence contracts/e2e.md#preserved-coverage This scenario retains custom and default marker controls, strict forwarding, changed typed inputs, warm plugin binary reuse, and actual fix and format publication. Separate legacy rows own broader loader transport and specialized edit bytes through rehearsal.
 */
export function case_lint_checks_and_fixes_with_contributor_options(
  root: string,
  run: (args: string[]) => SpawnSyncReturns<string>,
): void {
  TestUtilityPlugins.seedPackages(root, ["lint"]);
  fs.symlinkSync(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "packages",
      "lint",
      "test",
      "lint-contributor-demo",
    ),
    path.join(root, "node_modules", "lint-contributor-demo"),
    "junction",
  );
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      private: true,
      type: "module",
      dependencies: { "@ttsc/lint": "*" },
    }),
  );
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        strict: false,
        noEmit: true,
        types: [],
      },
      files: ["index.ts"],
    }),
  );
  fs.writeFileSync(
    path.join(root, "lint.config.ts"),
    `import type { ITtscLintConfig } from "@ttsc/lint";
import demo from "lint-contributor-demo";
import marker from "./marker.ts";
export default {
  plugins: { demo },
  rules: { "no-var": "error", "demo/no-marker-comment": ["warning", { markers: [marker] }] },
} satisfies ITtscLintConfig;
`,
  );
  const marker = path.join(root, "marker.ts");
  fs.writeFileSync(marker, 'export default "XXX";\n');
  const source = path.join(root, "index.ts");
  const comments = "// TODO default\n// XXX first\n// YYY second\n";
  const nullable =
    "export const lengthOf = (value: string | null): number => value.length";
  const input =
    comments + "var counter = 1;\nexport { counter };\n" + nullable + ";\n";
  fs.writeFileSync(source, input);

  const check = run(["--cwd", root, "--noEmit", "--strict"]);
  assert.equal(check.status, 2, check.stderr);
  const rows = (output: string) =>
    TestLint.parseDiagnostics(output).map(({ file, line, rule, severity }) => [
      path.basename(file),
      line,
      rule,
      severity,
    ]);
  const warning = (line: number) => [
    "index.ts",
    line,
    "demo/no-marker-comment",
    "warn",
  ];
  const build = /building source plugin "@ttsc\/lint"/g;
  assert.equal(check.stderr.match(build)?.length, 1, check.stderr);
  assert.deepEqual(
    rows(check.stderr),
    [warning(2), ["index.ts", 4, "no-var", "error"]],
    check.stderr,
  );
  assert.match(check.stderr, /XXX marker is not allowed\./);
  assert.equal(check.stderr.match(/TS18047/g)?.length, 1, check.stderr);
  assert.equal(fs.readFileSync(source, "utf8"), input);

  fs.writeFileSync(marker, 'export default "YYY";\n');
  const fix = run(["fix", "--cwd", root]);
  assert.equal(fix.status, 0, fix.stderr);
  assert.doesNotMatch(fix.stderr, build);
  assert.deepEqual(rows(fix.stderr), [warning(3)], fix.stderr);
  assert.match(fix.stderr, /YYY marker is not allowed\./);
  assert.equal(
    fs.readFileSync(source, "utf8"),
    comments + "let counter = 1;\nexport { counter };\n" + nullable + ";\n",
  );

  fs.writeFileSync(
    path.join(root, "format-options.ts"),
    "export default { format: { semi: false } };\n",
  );
  fs.writeFileSync(
    path.join(root, "lint.config.ts"),
    `import demo from "lint-contributor-demo";
import options from "./format-options.ts";
export default { plugins: { demo }, ...options };
`,
  );
  const format = run(["format", "--cwd", root]);
  assert.equal(format.status, 0, format.stderr);
  assert.doesNotMatch(format.stderr, build);
  assert.deepEqual(rows(format.stderr), [], format.stderr);
  assert.equal(
    fs.readFileSync(source, "utf8"),
    comments + "let counter = 1\nexport { counter }\n" + nullable + "\n",
  );
}
