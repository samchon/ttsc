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
 *
 * @evidence contracts/testing.md#behavioral-verification The real scan reads written sources and its returned text is compared.
 * @evidence contracts/testing.md#independent-expectations Each expected name is the one literal written in the source, or the given JSX runtime.
 * @evidence contracts/testing.md#distinguishing-cases Every row differs from another in one fact: extension, folder, comment, form of the import, or whether it is checked.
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
    ["checked.tsx", "", true, runtime, ""],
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

  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      failures
        .map(({ cause, message }) => `${message}: ${String(cause)}`)
        .join("\n"),
    );
}
