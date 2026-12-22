import assert from "node:assert/strict";
import childProcess from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { resolveGoCompiler } from "../../../../../packages/ttsc/src/plugin/internal/source/resolveGoCompiler";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the loader reads every `go.mod` ttsc ships without the Go tool.
 *
 * Each of the 37 manifests started `go mod edit` on every launch without
 * recorded answers (samchon/ttsc#2301). The answers are a table keyed by
 * content, which a compiler bump leaves behind, so this case also names the row
 * a changed manifest needs.
 *
 * 1. Read each shipped manifest through a reader whose Go tool does not exist, and
 *    compare the answer with the lines of the file.
 * 2. Compare the ttsc module, the one written in blocks, with the real `go mod
 *    edit -json`.
 * 3. Read a copy with one more line: the reader asks the missing tool.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader answers for the real shipped files; an absent tool turns any Go start into a failure.
 * @evidence contracts/testing.md#independent-expectations The `module` and `replace` lines of each file, read by this case, and Go's own JSON are the oracles, not the table.
 * @evidence contracts/testing.md#distinguishing-cases Shims, bridges and the ttsc module; a changed copy must reach the tool, so a lookup by path or module name fails.
 * @evidence contracts/testing.md#execution-ownership A unit that starts Go once, for one manifest; no plugin is built.
 */
export function test_shipped_go_mod_manifests_need_no_go_tool(): void {
  const root = TestProject.tmpdir("ttsc-shipped-go-mod-");
  const reader = SourcePluginWorkspace.createGoModReader(
    path.join(root, "absent-go"),
    "shipped",
    process.env,
  );
  const shipped = path.join(TestProject.WORKSPACE_ROOT, "packages", "ttsc");
  const directories = [
    shipped,
    ...["shim", "bridge"].flatMap((population) =>
      fs
        .readdirSync(path.join(shipped, population), {
          encoding: "utf8",
          recursive: true,
        })
        .filter((file) => path.basename(file) === "go.mod")
        .map((file) => path.dirname(path.join(shipped, population, file))),
    ),
  ];
  assert.equal(directories.length, 37);
  const stale: string[] = [];
  for (const directory of directories) {
    const bytes = fs.readFileSync(path.join(directory, "go.mod"));
    const text = bytes.toString("utf8");
    const expected = {
      modulePath: /^module (\S+)$/m.exec(text)?.[1],
      directives: [
        ...text.matchAll(/^(?:replace |\t)(\S+) => (\S+)$/gm),
      ].map(([, from, to]) => ({ Old: { Path: from }, New: { Path: to } })),
    };
    try {
      const { directives, modulePath } = reader.read(directory);
      assert.deepEqual({ directives, modulePath }, expected);
    } catch {
      const id = crypto
        .createHash("sha1")
        .update(`blob ${bytes.length}\0`)
        .update(bytes)
        .digest("hex");
      stale.push(`${id} ${JSON.stringify(expected)}`);
    }
  }
  assert.deepEqual(stale, [], "renew these rows of shippedGoModSyntax.ts");

  const go = childProcess.spawnSync(
    resolveGoCompiler(process.env).binary,
    ["mod", "edit", "-json", path.join(shipped, "go.mod")],
    { cwd: root, encoding: "utf8", windowsHide: true },
  );
  assert.equal(go.status, 0, go.stderr);
  const json = JSON.parse(go.stdout) as {
    Module: { Path: string };
    Replace: unknown[];
  };
  const answer = reader.read(shipped);
  assert.equal(answer.modulePath, json.Module.Path);
  assert.deepEqual(answer.directives, json.Replace);

  fs.writeFileSync(
    path.join(root, "go.mod"),
    `${fs.readFileSync(path.join(shipped, "shim", "core", "go.mod"), "utf8")}\n`,
  );
  assert.throws(() => reader.read(root), /Go toolchain was not found/);
}
