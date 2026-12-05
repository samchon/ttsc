import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";
import vm from "node:vm";
import ts from "ts-legacy";

import { factoryStringCorpus } from "../../../../utils/src/factoryStringCorpus";

/**
 * Verifies every printed string in the shared corpus retains its UTF-16 units.
 *
 * The generated source must preserve the input through UTF-8 and evaluation.
 * JSX attributes, JSX expressions and ordinary strings use distinct escaping.
 *
 * 1. Print every authored combination and encode the whole module as UTF-8.
 * 2. Transpile its JSX with TypeScript and evaluate the emitted module in V8.
 * 3. Compare every result with the original units and retain failing titles.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual factory and printer through the shared fixture, then independently decodes and evaluates one real module.
 * @evidence contracts/testing.md#independent-expectations The original input strings and the raw numeric-entity specimen's explicit units supply the verdict. TypeScript parses the source independently of the tested printer, and V8 evaluates its emitted strings.
 * @evidence contracts/testing.md#distinguishing-cases Both quote styles, both width policies and all three contexts retain all 660 printed rows. One raw numeric-entity input checks decoding independently of the printer.
 * @evidence contracts/testing.md#execution-ownership The factory unit runner owns the named test. Printing, transpilation and evaluation execute in process. The real TypeScript-Go emission and bundler transport belong to their legacy host cases during rehearsal.
 */
export function test_string_corpus_preserves_utf16_values(): void {
  const { expected, source } = factoryStringCorpus();
  assert.equal(expected.length, 661);
  const compiled = ts.transpileModule(Buffer.from(source, "utf8").toString(), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      jsxFactory: "jsx",
      target: ts.ScriptTarget.ES2022,
    },
    fileName: "factory-values.tsx",
    reportDiagnostics: true,
  });
  assert.deepEqual(
    compiled.diagnostics?.map(({ messageText }) =>
      ts.flattenDiagnosticMessageText(messageText, "\n"),
    ) ?? [],
    [],
    "printed strings must form a valid module",
  );
  const exports: { values?: unknown } = {};
  vm.runInNewContext(compiled.outputText, { exports });
  const values = exports.values;
  assert.ok(Array.isArray(values), "the emitted module must evaluate the rows");
  assert.equal(values.length, expected.length);
  const failures = new TestFailureLedger();
  expected.forEach(({ title, units }, index) =>
    failures.capture(() => {
      const value: unknown = values[index];
      assert.ok(typeof value === "string", title);
      assert.deepEqual(
        value.split("").map((unit) => unit.charCodeAt(0)),
        units,
        title,
      );
    }),
  );
  failures.throwIfFailed("Printed string corpus changed UTF-16 values");
}
