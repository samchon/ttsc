import assert from "node:assert/strict";
import path from "node:path";

import { predictCompiledOutputs } from "../../../../../packages/ttsc/src/compiler/internal/build/runExternalEmitProvenance";

/**
 * Verifies the output names predicted for a source are those TypeScript writes.
 *
 * Every owner of a stored or carried output rests on this prediction. A name
 * predicted wrongly either refuses a sound build or gives an output to another
 * source, and then ttsx runs the wrong file.
 *
 * 1. Predict the outputs of ordinary and arbitrary extensions (#3549).
 * 2. Predict sources beside, above and in another case than the root, and under a
 *    root whose name takes more bytes than characters.
 * 3. Predict under options that write elsewhere or write no JavaScript.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production predictor with literal options and paths of the running platform and compares every predicted name.
 * @evidence contracts/testing.md#independent-expectations TypeScript replaces the source extension, keeps `.jsx` only for `preserve`, relocates what the root contains and writes any other source beside itself. The expected names are written from those rules.
 * @evidence contracts/testing.md#distinguishing-cases A sibling folder that shares the root's prefix, a root spelled in another case, a multi-byte root, a copied project marker and an ordinary JSON file each separate one rule from its neighbour. A name that depends on the volume's case policy keeps both candidates.
 * @evidence contracts/testing.md#execution-ownership The predictor only computes on paths, so the case touches no file and starts no process.
 */
export function test_compiled_outputs_are_named_as_typescript_names_them(): void {
  const base = path.resolve("/project");
  const layout = { outDir: "dist", rootDir: "src" };
  const korean = { outDir: "dist", rootDir: "소스" };
  const deeper = { outDir: "dist", rootDir: "소스/패키지" };
  const rows: [
    options: Record<string, unknown>,
    source: string,
    outputs: string[],
  ][] = [
    // 1. Extensions under one layout.
    [layout, "src/a.ts", ["dist/a.js"]],
    [layout, "src/deep/a.tsx", ["dist/deep/a.js"]],
    [layout, "src/a.mts", ["dist/a.mjs"]],
    [layout, "src/a.cts", ["dist/a.cjs"]],
    [layout, "src/a.js", ["dist/a.js"]],
    [layout, "src/a.mjs", ["dist/a.mjs"]],
    [layout, "src/a.cjs", ["dist/a.cjs"]],
    [layout, "src/a.test.ts", ["dist/a.test.js"]],
    [{ ...layout, jsx: "preserve" }, "src/a.tsx", ["dist/a.jsx"]],
    [{ ...layout, jsx: "preserve" }, "src/a.jsx", ["dist/a.jsx"]],
    [{ ...layout, jsx: "preserve" }, "src/a.ts", ["dist/a.js"]],
    [layout, "src/a.d.ts", []],
    [layout, "src/a.d.mts", []],
    [layout, "src/a.d.cts", []],
    [layout, "src/Widget.D.ts", ["dist/Widget.D.js"]],
    [layout, "src/sheet.d.css.ts", []],
    [layout, "src/sheet.d.css.tsx", ["dist/sheet.d.css.js"]],
    [layout, "src/sheet.d.css.mts", ["dist/sheet.d.css.mjs"]],
    [layout, "src/assets.d.css/view.ts", ["dist/assets.d.css/view.js"]],
    [layout, "src/assets.d.css\\view.ts", ["dist/assets.d.css\\view.js"]],
    [layout, "src/a.vue", []],
    [layout, "src/settings.json", []],
    [layout, "src/package.json", ["dist/package.json"]],

    // 2. Where the source lies.
    [layout, "lib/a.ts", ["lib/a.js"]],
    [layout, "src-old/a.ts", ["src-old/a.js"]],
    [layout, "a.ts", ["a.js"]],
    [layout, "lib/package.json", []],
    [layout, "SRC/a.ts", ["SRC/a.js", "dist/a.js"]],
    [{ outDir: "dist", rootDir: "." }, "src/a.ts", ["dist/src/a.js"]],
    [korean, "소스/a.ts", ["dist/a.js"]],
    [korean, "소스/패키지/값.ts", ["dist/패키지/값.js"]],
    [korean, "a.ts", ["a.js"]],
    [deeper, "a.ts", ["a.js"]],
    [deeper, "package.json", []],

    // 3. What the options write.
    [{}, "src/a.ts", ["src/a.js"]],
    [{}, "src/package.json", []],
    [{ outDir: "" }, "src/a.ts", ["src/a.js"]],
    [{ outDir: "dist" }, "src/a.ts", []],
    [{ outDir: "src", rootDir: "src" }, "src/package.json", []],
    [{ ...layout, noEmit: true }, "src/a.ts", []],
    [{ ...layout, emitDeclarationOnly: true }, "src/a.ts", []],
    [{ ...layout, noEmit: false }, "src/a.ts", ["dist/a.js"]],
  ];
  assert.deepEqual(
    rows.map(([compilerOptions, source]) =>
      predictCompiledOutputs(
        { compilerOptions },
        base,
      )(path.join(base, source)),
    ),
    rows.map(([, , outputs]) => outputs.map((file) => path.join(base, file))),
    "compiler output prediction disagrees with declaration basenames",
  );
}
