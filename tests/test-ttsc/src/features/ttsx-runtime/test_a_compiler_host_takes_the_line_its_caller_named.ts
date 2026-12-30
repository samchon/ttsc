import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { buildNativeCompiler } from "../../../../../packages/ttsc/src/compiler/internal/buildNativeCompiler";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies the build of a compiler host takes the compiler line that its caller
 * named, and asks the project only without one.
 *
 * A caller that already selected its compiler may build the host for a folder
 * that has another one, or none.
 *
 * 1. Install a compiler that ttsc does not support, and require its refusal.
 * 2. Name the line beforehand, and require the build.
 *
 * @evidence contracts/testing.md#behavioral-verification The production function decides over a real project; only the build of the binary is supplied.
 * @evidence contracts/testing.md#independent-expectations The version of the installed compiler and the message are literals.
 * @evidence contracts/testing.md#distinguishing-cases The two calls differ in the named line alone.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project and starts nothing.
 */
export function test_a_compiler_host_takes_the_line_its_caller_named(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-host-line-"));
  new AuthoredCompiler(root);
  const packageRoot = path.join(root, "installed", "ttsc");
  fs.mkdirSync(packageRoot, { recursive: true });
  TestProject.writeFiles(root, {
    "package.json": '{"name":"app"}',
    "node_modules/typescript/package.json":
      '{"name":"typescript","version":"7.0.2"}',
  });
  const host = path.join(root, "host");
  let builds = 0;
  const build = (line?: "7.1"): string =>
    buildNativeCompiler(
      { cacheBaseDir: root, env: {}, line, packageRoot },
      () => {
        ++builds;
        return host;
      },
    );
  assert.throws(() => build(), /requires TypeScript 7\.1 or later/);
  assert.equal(builds, 0);
  assert.equal(build("7.1"), host);
  assert.equal(builds, 1);
}
