import assert from "node:assert/strict";
import path from "node:path";

import { compilerIncludeDirectories } from "../../../../../packages/ttsc/src/internal/compilerInput";

/**
 * Verifies a root wildcard lists the volume and avoids walking its children
 * when only direct files can match (#3471).
 *
 * 1. Compare absolute and relative includes from a nested config.
 * 2. Combine a flat root with a nested recursive include.
 * 3. Add recursion at the root in both orders.
 * 4. Answer nothing without a config or with type options of the command line, and
 *    pass over a config that holds no declarations.
 *
 * @evidence contracts/testing.md#behavioral-verification The production selector supplies the bases and the descent predicate used by trace and watch.
 * @evidence contracts/testing.md#independent-expectations Native path parsing gives the volume root. Only the pattern with a directory wildcard can match a child directory's files.
 * @evidence contracts/testing.md#distinguishing-cases Both config separators, a relative pattern, a nested base and overlapping root patterns separate prefix handling from descent.
 * @evidence contracts/testing.md#execution-ownership An in-process unit supplies a config and examines the plan without listing the volume.
 */
export function test_compiler_include_directories_keep_the_filesystem_root(): void {
  const root = path.parse(path.resolve(".")).root;
  const nested = path.join(root, "app", "src");
  const config = path.join(nested, "tsconfig.json");
  const plan = (include: string[]) =>
    compilerIncludeDirectories([config], [], () => ({ include }))!;
  const flat = path.join(root, "*.ts");
  for (const pattern of [flat, flat.replaceAll(path.sep, "/"), "\\*.ts"]) {
    const selected = plan([pattern, "*.ts", "sub/**/*.ts"]);
    assert.deepEqual(
      selected.includes.map(({ base }) => base),
      [root, nested, path.join(nested, "sub")],
      "absolute include lost its root",
    );
    assert.equal(selected.descends(root, "other"), false);
    assert.equal(selected.descends(path.join(nested, "sub"), "child"), true);
  }
  const deep = path.join(root, "**", "*.ts");
  for (const include of [
    [flat, deep],
    [deep, flat],
  ]) {
    const selected = plan(include);
    assert.deepEqual(selected.includes, [{ base: root, recursive: true }]);
    assert.equal(selected.descends(root, "other"), true);
  }

  assert.equal(compilerIncludeDirectories([], []), undefined);
  assert.equal(
    compilerIncludeDirectories([config], ["--types", "node"], () => ({})),
    undefined,
  );
  const broken = path.join(nested, "broken.json");
  const empty = path.join(nested, "empty.json");
  assert.deepEqual(
    compilerIncludeDirectories([broken, empty, config], [], (file) => {
      if (file === broken) throw new Error("unreadable");
      return file === empty ? null : { include: ["sub/*.ts"] };
    })?.includes,
    [{ base: path.join(nested, "sub"), recursive: true }],
  );
}
