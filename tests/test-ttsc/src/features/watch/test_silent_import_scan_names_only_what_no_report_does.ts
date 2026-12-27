import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies which sources the scan reads, which of their imports it names, and
 * when it reads one again.
 *
 * An import that is not named here waits for declarations nobody watches for;
 * one named without need costs a question to the compiler with every build.
 *
 * 1. Scan one source per row: the extension, the place, the comment and the
 *    checking decide alone whether its import or its JSX runtime is named.
 * 2. Write a source again under the same fingerprint, under another one and
 *    without any: only the first keeps what was read.
 * 3. Scan one Program through builds that move nothing, its members and one
 *    source: what each member answers is no longer named, and only other
 *    members are visited as a whole (samchon/ttsc#2903).
 * 4. Scan sources that never move while their checking and the JSX runtime change:
 *    the answer kept from the build before does not outlive either.
 *
 * @evidence contracts/testing.md#behavioral-verification The real scan reads written sources; its returned text is compared, and the given members count how often they are visited.
 * @evidence contracts/testing.md#independent-expectations Each expected name is the one literal written in the source, or the given JSX runtime.
 * @evidence contracts/testing.md#distinguishing-cases Every row differs from another in one fact: extension, folder, comment, form of the import, or whether it is checked. The members answer by a declaration, by a folder's index and by a package, and leave again.
 * @evidence contracts/testing.md#execution-ownership The unit owns one temporary folder; no process or watcher starts.
 */
export function test_silent_import_scan_names_only_what_no_report_does(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-silent-scan-"),
  );
  const write = (name: string, text: string): Map<string, string> => {
    const file = path.join(root, ...name.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, "utf8");
    return new Map([["key", file]]);
  };
  const effect = 'import "library";\n';
  const binding = 'import value from "library";\n';
  const runtime = "library/jsx-runtime";

  // 1.
  const failures: Error[] = [];
  for (const [name, text, checked, jsx, expected] of [
    ["effect.ts", effect, true, undefined, "library"],
    ["effect.mts", effect, true, undefined, "library"],
    ["effect.cts", effect, true, undefined, "library"],
    ["effect.mjs", effect, true, undefined, "library"],
    ["effect.json", effect, true, undefined, ""],
    ["node_modules/other/effect.ts", effect, true, undefined, ""],
    ["my_node_modules/other/effect.ts", effect, true, undefined, "library"],
    ["node_modules_old/other/effect.ts", effect, true, undefined, "library"],
    ["checked.ts", binding, true, undefined, ""],
    ["unchecked.ts", binding, false, undefined, "library"],
    ["ignored.ts", `// @ts-ignore\n${binding}`, true, undefined, "library"],
    ["plain.ts", "", false, runtime, ""],
    ["markup.tsx", "", false, runtime, runtime],
    ["markup.jsx", "", false, runtime, runtime],
    ["checked.tsx", "", true, runtime, runtime],
    ["ignored.tsx", "// @ts-ignore\n", true, runtime, runtime],
    ["both.tsx", binding, false, runtime, `library\n${runtime}`],
  ] as const)
    try {
      assert.equal(
        new SilentImportScan().read(
          write(name, text),
          () => "1",
          () => !checked,
          jsx,
        ),
        expected,
      );
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }

  // 2.
  for (const [name, first, second, expected] of [
    ["the same fingerprint", "1", "1", "former"],
    ["another fingerprint", "1", "2", "latter"],
    ["no fingerprint", undefined, undefined, "latter"],
  ] as const)
    try {
      const scan = new SilentImportScan();
      const read = (text: string, fingerprint: string | undefined): string =>
        scan.read(
          write("again.ts", `import "${text}";\n`),
          () => fingerprint,
          () => false,
        );
      assert.equal(read("former", first), "former");
      assert.equal(read("latter", second), expected);
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }

  // 3.
  const scan = new SilentImportScan();
  const fingerprints = new Map<string, string>();
  const member = (name: string, text: string, fingerprint: string): string => {
    const [file] = write(name, text).values();
    fingerprints.set(file!, fingerprint);
    return file!;
  };
  const effects = (...names: string[]): string =>
    names.map((name) => `import "${name}";\n`).join("");
  const main = member("app/main.ts", effects("./part", "./folder"), "1");
  const side = member("app/side.mts", effects("typed", "untyped"), "1");
  const part = member("app/part.d.ts", "", "1");
  const folder = member("app/folder/index.tsx", "", "1");
  const typed = member("node_modules/typed/index.d.ts", "", "1");
  const near = (name: string): string => path.join(root, "app", name);
  const membership = (...files: string[]): Members =>
    new Members(files.map((file) => [file, file]));
  const few = membership(main, side);
  const more = membership(main, side, part, folder, typed);
  for (const [name, members, edit, visits, expected] of [
    ["no member answers", few, undefined, 2, "all"],
    ["the same members", few, undefined, 0, "all"],
    ["members that answer", more, undefined, 2, "untyped"],
    ["an edit", more, effects("./part", "./gone"), 0, "gone"],
    ["its repair", more, effects("./part"), 0, "untyped"],
    ["the former members", few, undefined, 2, "part"],
  ] as const)
    try {
      members.visits = 0;
      if (edit !== undefined) member("app/main.ts", edit, name);
      assert.equal(
        scan.read(
          members,
          (key) => fingerprints.get(key),
          () => false,
        ),
        {
          all: [near("folder"), near("part"), "typed", "untyped"],
          gone: [near("gone"), "untyped"],
          part: [near("part"), "typed", "untyped"],
          untyped: ["untyped"],
        }[expected]
          .sort()
          .join("\n"),
      );
      assert.equal(members.visits, visits, "visits of all members");
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }

  // 4.
  const resting = new SilentImportScan();
  const unmoved = membership(
    member("rest/bound.ts", binding, "1"),
    member("rest/view.tsx", effect.replace("library", "style"), "1"),
  );
  for (const [name, checked, jsx, expected] of [
    ["both checked", true, runtime, `${runtime}\nstyle`],
    ["again", true, runtime, `${runtime}\nstyle`],
    ["neither checked", false, runtime, `library\n${runtime}\nstyle`],
    ["another runtime", false, "other/jsx", "library\nother/jsx\nstyle"],
    ["no runtime", false, undefined, "library\nstyle"],
    ["checked once more", true, undefined, "style"],
  ] as const)
    try {
      assert.equal(
        resting.read(
          unmoved,
          () => "1",
          () => !checked,
          jsx,
        ),
        expected,
      );
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }

  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      failures
        .map(({ cause, message }) => `${message}: ${String(cause)}`)
        .join("\n"),
    );
}

/** The members of a Program, counting how often all of them are visited. */
class Members extends Map<string, string> {
  public visits = 0;

  public override [Symbol.iterator](): MapIterator<[string, string]> {
    ++this.visits;
    return super[Symbol.iterator]();
  }

  public override forEach(
    visit: (file: string, key: string, map: Map<string, string>) => void,
  ): void {
    ++this.visits;
    super.forEach(visit);
  }

  public override values(): MapIterator<string> {
    ++this.visits;
    return super.values();
  }
}
