import assert from "node:assert/strict";
import path from "node:path";

import { sharedCompileIdentity } from "../../../../../packages/unplugin/src/core/transform/session/sharedCompileIdentity";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the identity of a compile configuration.
 *
 * The identity must separate option and resolved-compiler changes before any
 * worker shares output: two configurations under one identity hand each other
 * output that neither asked for.
 *
 * 1. Compare equal configurations and change each identity-bearing field.
 * 2. Compare two source roots that resolve one compiler.
 * 3. Resolve an authored native compiler and change only its version in place.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls source sharedCompileIdentity directly; equal options retain a 48-hex identity while aliases, options, plugins, the resolved compiler and the config separate it.
 * @evidence contracts/testing.md#independent-expectations The public sharing contract requires unequal identities for different compile inputs. Authored native manifest versions 7.1.0-dev.identity and 7.0.2 must separate the same project's compile identity.
 * @evidence contracts/testing.md#distinguishing-cases Equal versus changed configurations, two roots of one compiler, and one project of which only the resolved native compiler version changes. No collision-resistance claim follows from the hash-format assertion.
 * @evidence contracts/testing.md#execution-ownership test-unplugin discovers this direct authored-source entry before a build. Temporary manifest files are actual resolver inputs, not a consumer installation, and these operations start no compiler, native producer, watcher or child process. The real dead-PID takeover and publication-store cases remain E2E.
 */
export function test_the_identity_of_a_shared_compile_separates_every_configuration(): void {
  const rows = new TestFailureLedger();
  const compile = {
    aliasPaths: { "@/*": ["/project/src/*"] },
    compilerOptions: { removeComments: true },
    plugins: [{ transform: "typia/lib/transform" }],
    projectRoot: process.cwd(),
    tsconfig: path.resolve("/project/tsconfig.json"),
  };
  // A project that resolves a TypeScript-Go of another version.
  const otherCompiler = TestProject.tmpdir("ttsc-unplugin-shared-compiler-");
  TestProject.writeFiles(otherCompiler, {
    "package.json": '{"private":true}',
    "node_modules/typescript/package.json":
      '{"name":"typescript","version":"7.1.0-dev.identity"}',
    "child/package.json": '{"private":true}',
  });
  const id = sharedCompileIdentity(compile);
  assert.match(id, /^[0-9a-f]{48}$/);
  assert.equal(sharedCompileIdentity({ ...compile }), id);
  for (const changed of [
    { aliasPaths: {} },
    { compilerOptions: {} },
    { plugins: undefined },
    { projectRoot: otherCompiler },
    { tsconfig: path.resolve("/project/tsconfig.app.json") },
  ])
    rows.row(Object.keys(changed).join(), () =>
      assert.notEqual(sharedCompileIdentity({ ...compile, ...changed }), id),
    );
  const beforeVersionChange = sharedCompileIdentity({
    ...compile,
    projectRoot: otherCompiler,
  });
  rows.row("two source roots that resolve one compiler", () =>
    assert.notEqual(
      sharedCompileIdentity({
        ...compile,
        projectRoot: path.join(otherCompiler, "child"),
      }),
      beforeVersionChange,
      "different source roots must not share output",
    ),
  );
  TestProject.writeFiles(otherCompiler, {
    "node_modules/typescript/package.json":
      '{"name":"typescript","version":"7.0.2"}',
  });
  rows.row("another version of the native compiler", () =>
    assert.notEqual(
      sharedCompileIdentity({ ...compile, projectRoot: otherCompiler }),
      beforeVersionChange,
      "the version alone must separate shared output",
    ),
  );
  rows.throwIfFailed("two different compiles share one identity");
}
