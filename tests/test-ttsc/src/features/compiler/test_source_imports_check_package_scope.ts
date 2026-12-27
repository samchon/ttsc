import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { CompilerProjectSelection } from "../../../../../packages/ttsc/src/compiler/internal/project/CompilerProjectSelection";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that the first eligible package controls reuse (#3542).
 *
 * 1. Compare a bare builtin with its node URI and an installed declaration.
 * 2. Shadow an ancestor installation with a package self-reference.
 * 3. Add a nearer package boundary and then restore the self-reference.
 *
 * @evidence contracts/testing.md#behavioral-verification Both scans read an authored membership and real installations. A manifest change rechecks the same silent source.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go's resolveNodeLikeWorker checks the nearest scope before installations. Its URI branch skips node_modules. SelfName survives disabling Exports.
 * @evidence contracts/testing.md#distinguishing-cases A root, a subpath, a scoped package, a builtin, an indexed installation and an unrelated nested manifest separate these decisions.
 * @evidence contracts/testing.md#execution-ownership The unit runner calls this export. The temporary project needs no compiler or watcher process.
 */
export function test_source_imports_check_package_scope(): void {
  const root = TestProject.createProject({
    "tsconfig.json": "{}",
    "app/src/main.ts": "",
    "app/local.ts": "export {};",
    "app/node_modules/fs/index.d.ts": "export {};",
    "app/node_modules/fs/promises.d.ts": "export {};",
    "node_modules/@org/pkg/index.d.ts": "export {};",
    "node_modules/@org/pkg/sub.d.ts": "export {};",
  });
  const file = path.join(root, "app", "src", "main.ts");
  const scope = path.join(root, "app", "package.json");
  const inner = path.join(root, "app", "src", "package.json");
  const noExports = SourceImports.redirects(
    CompilerProjectSelection.read({
      cwd: root,
      passthrough: ["--resolvePackageJsonExports", "false"],
    }),
  );
  const change = { changed: [file], complete: true } as const;
  for (const name of ["fs", "fs/promises"]) {
    const installed = path.join(
      root,
      "app/node_modules/fs",
      name === "fs" ? "index.d.ts" : "promises.d.ts",
    );
    for (const [request, members, ask] of [
      [name, [file], true],
      [`node:${name}`, [file], false],
      [name, [file, installed], false],
    ] as const) {
      fs.writeFileSync(file, `import "${request}";`);
      const list = new JoiningSourceScan().joins(change, members);
      const silent = new SilentImportScan().read(
        new Map(members.map((member) => [member, member])),
        () => "1",
        () => false,
      );
      assert.deepEqual(
        [list, silent],
        [ask, ask ? request : ""],
        "a bare builtin hid an installation",
      );
    }
  }
  fs.writeFileSync(
    scope,
    JSON.stringify({
      name: "@org/pkg",
      exports: { ".": "./local.ts", "./sub": "./local.ts" },
    }),
  );
  for (const rules of [undefined, noExports]) {
    for (const name of ["@org/pkg", "@org/pkg/sub"]) {
      const members = [
        file,
        path.join(root, "node_modules/@org/pkg/index.d.ts"),
        path.join(root, "node_modules/@org/pkg/sub.d.ts"),
      ];
      const files = new Map(members.map((member) => [member, member]));
      fs.writeFileSync(file, `import "${name}";`);
      const scan = new SilentImportScan();
      const check = (ask: boolean): void => {
        scan.manifestChanged();
        const silent = scan.read(
          files,
          () => "same",
          () => false,
          undefined,
          rules,
        );
        const list = new JoiningSourceScan().joins(change, members, rules);
        assert.deepEqual([list, silent], [ask, ask ? name : ""], name);
      };
      check(true);
      fs.writeFileSync(inner, "{}");
      check(false);
      fs.unlinkSync(inner);
      check(true);
    }
  }
}
