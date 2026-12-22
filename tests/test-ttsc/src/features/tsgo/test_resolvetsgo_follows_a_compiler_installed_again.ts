import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { resolveTsgo } from "../../../../../packages/ttsc/src/compiler/internal/resolveTsgo";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that one process finds the compiler installed now, not the one it
 * resolved before.
 *
 * Node keeps a resolved path as long as the process lives. A watch that asked
 * again after a package manager had linked another version got the former one,
 * or an error once its directory was gone (samchon/ttsc#2729).
 *
 * 1. Link one version, resolve it, link the next one and resolve that.
 * 2. Move the platform package to a nested place and back, resolving each time.
 * 3. Remove the former version and resolve once more.
 * 4. After each, require that the executable is the last file the caller hears of,
 *    since one replaced alone is seen in no other file.
 *
 * @evidence contracts/testing.md#behavioral-verification The production resolver answers in one process over package trees that change between its calls.
 * @evidence contracts/testing.md#independent-expectations Versions and places are authored here, and every expected path is joined from them.
 * @evidence contracts/testing.md#distinguishing-cases A former package that still exists, one that is gone, and a platform package that moves both ways under an unmoved compiler package.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned directory; the executables are empty files that never run.
 */
export function test_resolvetsgo_follows_a_compiler_installed_again(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-tsgo-again-"));
  const platform = path.join(
    "@typescript",
    `typescript-${process.platform}-${process.arch}`,
  );
  const executable = path.join(
    "lib",
    process.platform === "win32" ? "tsc.exe" : "tsc",
  );
  const link = path.join(root, "node_modules", "typescript");
  fs.mkdirSync(path.dirname(link));
  const [former, next] = ["7.1.2", "7.1.3"].map((version) => {
    const modules = path.join(root, "store", version, "node_modules");
    const compiler = path.join(modules, "typescript");
    const hoisted = path.join(modules, platform);
    fs.mkdirSync(compiler, { recursive: true });
    fs.mkdirSync(path.join(hoisted, "lib"), { recursive: true });
    fs.writeFileSync(
      path.join(compiler, "package.json"),
      JSON.stringify({ name: "typescript", version }),
    );
    fs.writeFileSync(path.join(hoisted, "package.json"), "{}");
    fs.writeFileSync(path.join(hoisted, executable), "");
    return { compiler, hoisted, modules, version };
  }) as [Installed, Installed];
  const select = (): [version: string, binary: string] => {
    const inputs: string[] = [];
    const { binary, version } = resolveTsgo({
      cwd: root,
      env: {},
      onCompilerInput: (file) => inputs.push(file),
    });
    assert.equal(inputs.at(-1), binary);
    return [version, binary];
  };

  for (const { compiler, hoisted, version } of [former, next]) {
    if (fs.existsSync(link)) fs.unlinkSync(link);
    fs.symlinkSync(
      compiler,
      link,
      process.platform === "win32" ? "junction" : "dir",
    );
    assert.deepEqual(select(), [version, path.join(hoisted, executable)]);
  }

  const nested = path.join(next.compiler, "node_modules", platform);
  fs.mkdirSync(path.dirname(nested), { recursive: true });
  for (const [from, to] of [
    [next.hoisted, nested],
    [nested, next.hoisted],
  ] as const) {
    fs.renameSync(from, to);
    assert.deepEqual(select(), [next.version, path.join(to, executable)]);
  }

  fs.rmSync(former.modules, { recursive: true });
  assert.deepEqual(select(), [
    next.version,
    path.join(next.hoisted, executable),
  ]);
}

/** One version in the store its link may name. */
type Installed = {
  compiler: string;
  hoisted: string;
  modules: string;
  version: string;
};
