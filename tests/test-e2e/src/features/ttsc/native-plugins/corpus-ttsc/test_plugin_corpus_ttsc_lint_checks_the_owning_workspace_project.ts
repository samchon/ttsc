import { SHARED_PLUGIN_CACHE_DIR } from "../../../../internal/ttsc/internal/plugin-cache";
import {
  assert,
  fs,
  goPath,
  path,
  setupLintProject,
  spawn,
  ttscBin,
} from "../../../../internal/ttsc/internal/plugin-corpus";

/**
 * Verifies that a pnpm link delegates lint and type checking to its owner.
 *
 * 1. Link source- and declaration-exporting packages, including an injected copy.
 * 2. Give the source package a distinct lint config and stricter tsconfig.
 * 3. Run the consumer check and verify which project reports each diagnostic.
 *
 * @evidence contracts/testing.md#behavioral-verification The public CLI opens a linked source package with its own rules and strict compiler options. A source visible only to the sibling project reports TS7006, while the consumer's no-var rule does not run on the sibling. A declaration-only package does not run its own check.
 * @evidence contracts/testing.md#independent-expectations The authored type and lint errors and distinct entry suffixes establish expectations independently of compiler-reported membership.
 * @evidence contracts/testing.md#distinguishing-cases The direct source link and an injected-only package each report their own finding. Two imports of the injected package produce one diagnostic. A declaration-only package has authored failures under its own config, and importing its declaration leaves those failures unreported.
 * @evidence contracts/testing.md#execution-ownership The E2E runner invokes this named corpus export against the real CLI and workspace-linked native lint package.
 * @evidence contracts/e2e.md#necessary-boundary The launcher must act on the native ownership report and resolve the target project's compiler options and plugin config independently. A native selection unit cannot verify that process boundary.
 * @evidence contracts/e2e.md#shared-execution Both packages and the consumer share one fixture and the existing source-plugin cache. Only the CLI invocation needed to cross the boundaries is run.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The tracked consumer directory owns all packages, junctions and authored changes. The shared producer is read-only, and the test requires normal process completion.
 * @evidence contracts/e2e.md#preserved-coverage The test checks exact ownership, lint precedence, one package check and the declaration boundary without replacing existing compiler or lint coverage.
 */
export function test_plugin_corpus_ttsc_lint_checks_the_owning_workspace_project(): void {
  const root = setupLintProject("lint-violations");
  const write = (file: string, contents: string): void => {
    const destination = path.join(root, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, contents);
  };
  write("pnpm-workspace.yaml", 'packages: ["packages/*"]\n');
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        noEmit: true,
        strict: false,
        plugins: [{ transform: "@ttsc/lint" }],
      },
      include: ["src"],
    }),
  );
  write("lint.config.json", JSON.stringify({ rules: { "no-var": "error" } }));
  write(
    "src/main.ts",
    'export { value } from "fixture-link";\nexport { value as injected } from "injected-source";\nexport { declared } from "fixture-types";\n',
  );
  write("src/other.ts", 'export { value } from "injected-source";\n');
  for (const [name, entry] of [
    ["fixture-source", "./src/index.ts"],
    ["fixture-link", "./src/index.ts"],
    ["fixture-types", "./lib/index.d.ts"],
  ] as const) {
    const directory = `packages/${name}`;
    write(`${directory}/package.json`, JSON.stringify({ name, types: entry }));
    write(
      `${directory}/tsconfig.json`,
      JSON.stringify({
        compilerOptions: {
          module: "NodeNext",
          strict: true,
          plugins: [{ transform: "@ttsc/lint" }],
        },
        include: ["src"],
      }),
    );
    write(
      `${directory}/lint.config.json`,
      JSON.stringify({ rules: { "no-debugger": "error" } }),
    );
    write(`${directory}/src/index.ts`, "debugger;\nexport var value = 1;\n");
    if (name !== "fixture-link")
      write(
        `${directory}/src/own.ts`,
        "export function checked(input) { return input; }\n",
      );
    if (name !== "fixture-source")
      fs.symlinkSync(
        path.join(root, directory),
        path.join(root, "node_modules", name),
        "junction",
      );
  }
  const injected =
    "node_modules/.pnpm/fixture-source@file+packages+fixture-source/node_modules/fixture-source";
  write(
    `${injected}/package.json`,
    JSON.stringify({ name: "fixture-source", types: "./src/index.ts" }),
  );
  fs.mkdirSync(path.join(root, injected, "src"));
  fs.linkSync(
    path.join(root, "packages/fixture-source/src/index.ts"),
    path.join(root, injected, "src/index.ts"),
  );
  fs.symlinkSync(
    path.join(root, injected),
    path.join(root, "node_modules", "injected-source"),
    "junction",
  );
  write(
    "node_modules/.modules.yaml",
    `layoutVersion: 5\ninjectedDeps:\n  packages/fixture-source:\n    - ${injected}\n`,
  );
  write(
    "packages/fixture-types/lib/index.d.ts",
    "export declare const declared: number;\n",
  );

  const result = spawn(ttscBin, ["check"], {
    cwd: root,
    env: { PATH: goPath(), TTSC_CACHE_DIR: SHARED_PLUGIN_CACHE_DIR },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(
    result.stderr.match(/\[no-debugger\]/g)?.length,
    2,
    result.stderr,
  );
  assert.equal(result.stderr.match(/TS7006/g)?.length, 1, result.stderr);
  assert.doesNotMatch(result.stderr, /\[no-var\]|fixture-types/);
}
