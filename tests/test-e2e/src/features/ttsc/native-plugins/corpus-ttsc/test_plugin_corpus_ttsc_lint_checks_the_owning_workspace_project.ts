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
 * 1. Link source- and declaration-exporting packages, including a transitively
 *    reached junction and an injected copy.
 * 2. Give the source package a distinct lint config and stricter tsconfig.
 * 3. Build the consumer and check the project diagnostics and blocked emit.
 * 4. Fix the type error and change the lint rules, then check the new emit.
 *
 * @evidence contracts/testing.md#behavioral-verification The public CLI checks a linked source package with its own rules and strict compiler options before emit. A source visible only to the sibling project reports TS7006, while the consumer's no-var rule does not run on the sibling. After editing the rules and fixing the type error, the same consumer emits its module.
 * @evidence contracts/testing.md#independent-expectations The authored type and lint errors and distinct entry suffixes establish expectations independently of compiler-reported membership.
 * @evidence contracts/testing.md#distinguishing-cases The transitively reached junction and an injected-only package each report one finding from their TypeScript lint configs. The declaration-only package and a cycle back to the caller's unused default config report no authored failures. The second build leaves both debugger statements in place while disabling the rule.
 * @evidence contracts/testing.md#execution-ownership The E2E runner invokes this named corpus export against the real CLI and workspace-linked native lint package.
 * @evidence contracts/e2e.md#necessary-boundary The launcher must act on the native ownership report and resolve the target project's compiler options and plugin config independently. A native selection unit cannot verify that process boundary.
 * @evidence contracts/e2e.md#shared-execution The packages and both builds share one fixture and source-plugin cache. The second CLI invocation observes changes after the first build populated that cache.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The tracked consumer directory owns all packages, junctions and authored changes. The first build joins before those edits. Plugin source is read-only across both invocations, while the lint configs and the sibling's type error change between them.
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
    "package.json",
    JSON.stringify({ name: "fixture-consumer", private: true }),
  );
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { strict: true },
      files: ["default-only.ts"],
    }),
  );
  write(
    "default-only.ts",
    "export function invalid(value) { return value; }\n",
  );
  write(
    "tsconfig.check.json",
    JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        outDir: "lib",
        rootDir: "src",
        strict: false,
        plugins: [{ transform: "@ttsc/lint" }],
      },
      include: ["src"],
    }),
  );
  write("lint.config.json", JSON.stringify({ rules: { "no-var": "error" } }));
  write(
    "src/main.ts",
    'export { value as injected } from "injected-source";\nexport { declared } from "fixture-types";\n',
  );
  write("src/other.ts", 'export { value } from "injected-source";\n');
  write("src/cycle.ts", "export const cycle = 1;\n");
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
      `${directory}/lint.config.ts`,
      'export default { rules: { "no-debugger": "error" } };\n',
    );
    write(`${directory}/src/index.ts`, "debugger;\nexport var value = 1;\n");
    if (name !== "fixture-link")
      write(
        `${directory}/src/own.ts`,
        'export { value } from "fixture-link";\nexport { cycle } from "../../../src/cycle";\nexport function checked(input) { return input; }\n',
      );
    if (name !== "fixture-source")
      fs.symlinkSync(
        path.join(root, directory),
        path.join(root, "node_modules", name),
        "junction",
      );
  }
  const injected =
    "virtual-store/fixture-source@file+packages+fixture-source/node_modules/fixture-source";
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
    `layoutVersion: 5\nvirtualStoreDir: ../virtual-store\ninjectedDeps:\n  packages/fixture-source:\n    - ${injected}\n`,
  );
  write(
    "packages/fixture-types/lib/index.d.ts",
    "export declare const declared: number;\n",
  );

  const build = () =>
    spawn(ttscBin, ["build", "-p", "tsconfig.check.json"], {
      cwd: root,
      env: { PATH: goPath(), TTSC_CACHE_DIR: SHARED_PLUGIN_CACHE_DIR },
    });
  const result = build();
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(
    result.stderr.match(/\[no-debugger\]/g)?.length,
    2,
    result.stderr,
  );
  assert.equal(result.stderr.match(/TS7006/g)?.length, 1, result.stderr);
  assert.match(result.stderr, /fixture-link[/\\]tsconfig\.json/);
  assert.match(result.stderr, /fixture-source[/\\]tsconfig\.json/);
  assert.doesNotMatch(result.stderr, /\[no-var\]|fixture-types|default-only/);
  const emitted = path.join(root, "lib", "main.js");
  assert.equal(fs.existsSync(emitted), false);

  for (const name of ["fixture-source", "fixture-link"])
    write(
      "packages/" + name + "/lint.config.ts",
      'export default { rules: { "no-debugger": "off" } };\n',
    );
  write(
    "packages/fixture-source/src/own.ts",
    'export { value } from "fixture-link";\nexport { cycle } from "../../../src/cycle";\nexport function checked(input: number) { return input; }\n',
  );
  const rebuilt = build();
  assert.equal(rebuilt.error, undefined);
  assert.equal(rebuilt.signal, null);
  assert.equal(rebuilt.status, 0, rebuilt.stderr);
  assert.match(fs.readFileSync(emitted, "utf8"), /injected-source/);
}
