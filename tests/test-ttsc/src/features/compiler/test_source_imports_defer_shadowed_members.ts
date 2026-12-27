import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a member cannot hide a higher-priority import candidate (#3483).
 *
 * 1. Put a nearer installation outside the Program and ask from two scopes.
 * 2. Put a real package beside a declaration package with the same name.
 * 3. Put an earlier file beside a declaration or directory index.
 * 4. Remove each earlier candidate and require the member answer again.
 *
 * @evidence contracts/testing.md#behavioral-verification The silent and pre-emit scans see authored members and real candidate paths.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go looks for the package before its declaration package, files before directory indexes and TypeScript before JavaScript.
 * @evidence contracts/testing.md#distinguishing-cases A shared parent, an empty directory after removal, scoped names, both module families and a redirect separate the reasons to ask.
 * @evidence contracts/testing.md#execution-ownership One in-process unit creates temporary sources. No compiler or watcher starts.
 */
export function test_source_imports_defer_shadowed_members(): void {
  const root = TestProject.tmpdir("ttsc-shadow-");
  const write = (name: string): string => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "export {};\n");
    return file;
  };
  const main = write("app/main.ts");
  const sibling = write("other/main.ts");
  const check = (
    specifier: string,
    members: string[],
    ask: boolean,
    source = main,
    reason = ask ? "a shadowed member answered the import" : specifier,
  ): void => {
    fs.writeFileSync(source, `import "${specifier}";\n`);
    const files = [source, ...members];
    const silent = new SilentImportScan().read(
      new Map(files.map((file) => [file, file])),
      () => "first",
      () => false,
    );
    const joins = new JoiningSourceScan().joins(
      { changed: [source], complete: true },
      files,
    );
    const name = specifier.startsWith(".")
      ? path.resolve(path.dirname(source), specifier)
      : specifier;
    assert.deepEqual(
      { silent, joins },
      { silent: ask ? name : "", joins: ask },
      reason,
    );
  };

  for (const [name, typed] of [
    ["dep", "dep"],
    ["@org/api", "org__api"],
  ] as const) {
    const shared = write(`node_modules/${name}/index.d.ts`);
    const local = write(`app/node_modules/${name}/index.ts`);
    check(name, [shared], true);
    check(name, [shared], false, sibling);
    check(name, [local, shared], false);
    const declaration = write(`app/node_modules/@types/${typed}/index.d.ts`);
    check(name, [declaration], true);
    const other = write(`app/node_modules/${name}/other.ts`);
    check(name, [declaration, other], true);
    check(name, [declaration, local], false);
    fs.unlinkSync(other);
    fs.unlinkSync(local);
    check(name, [declaration], false);
    check(name, [shared], true);
    const js = write(`app/node_modules/${name}/index.js`);
    check(name, [js], true);
    check(name, [declaration], false, main, "JavaScript hid a declaration");
    const manifest = write(`app/node_modules/${name}/package.json`);
    fs.writeFileSync(manifest, '{"types":"./custom.d.ts"}');
    const custom = write(`app/node_modules/${name}/custom.d.ts`);
    check(name, [declaration], true);
    fs.unlinkSync(manifest);
    check(name, [declaration], false);
    const subpath = write(`app/node_modules/@types/${typed}/custom.d.ts`);
    for (const first of [true, false]) {
      const index = SourceImports.index([main, declaration, subpath]);
      for (const root of [first, !first]) {
        const specifier = root ? name : `${name}/custom`;
        assert.equal(SourceImports.answered(index, specifier, main), root);
      }
    }
    fs.unlinkSync(subpath);
    fs.unlinkSync(custom);
    fs.unlinkSync(declaration);
    check(name, [js], true);
    fs.unlinkSync(js);
    check(name, [shared], false);

    // One index spans these scans. A new installation must invalidate both
    // the negative lookup and the observation of an empty directory.
    const scan = new SilentImportScan();
    const files = new Map([main, shared].map((file) => [file, file]));
    const read = () =>
      scan.read(
        files,
        () => "same",
        () => false,
      );
    assert.equal(read(), "");
    fs.writeFileSync(local, "export {};\n");
    scan.manifestChanged();
    assert.equal(read(), name);
    fs.unlinkSync(local);
    scan.manifestChanged();
    assert.equal(read(), "");
  }

  for (const [requested, member, earlier] of [
    ["feature", "feature/index.ts", "feature.ts"],
    ["feature", "feature/index.ts", "feature/package.json"],
    ["data.js", "data.d.ts", "data.ts"],
    ["view.jsx", "view.ts", "view.tsx"],
    ["module.mjs", "module.d.mts", "module.mts"],
    ["script.cjs", "script.d.cts", "script.cts"],
    ["file.json", "file.json", "file.d.json.ts"],
  ] as const) {
    const present = write(`app/${member}`);
    const candidate = write(`app/${earlier}`);
    if (earlier.endsWith("package.json")) {
      write("app/feature/redirect.ts");
      fs.writeFileSync(candidate, '{"types":"./redirect.ts"}');
    }
    check(`./${requested}`, [present], true);
    fs.unlinkSync(candidate);
    check(`./${requested}`, [present], false);
  }
  const ts = write("app/both.ts");
  const tsx = write("app/both.tsx");
  check("./both.js", [ts], false);
  check("./both.js", [tsx], true);
  check("./both.jsx", [tsx], false);
  check("./both.jsx", [ts], true);
}
