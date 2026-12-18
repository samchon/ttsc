import fs from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { load, resolve } from "./typescript-loader.mjs";

// Workspace unit tests execute the authored TypeScript export, before a build.
// Dependencies keep their normal runtime exports and package integration stays
// on register-typescript-loader.mjs, which exercises the shipped JavaScript.
const commonjsSources = [
  "ttsc",
  "wasm",
  "graph",
  "playground",
  "banner",
  "paths",
  "strip",
  "lint",
  "evidence",
]
  .map((owner) => new URL(`../packages/${owner}/src/`, import.meta.url).href)
  .concat(
    new URL("../benchmarks/evidence/src/", import.meta.url).href,
  );

function compileCommonjs(filename) {
  return ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      esModuleInterop: true,
      inlineSourceMap: true,
      inlineSources: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ESNext,
    },
    fileName: filename,
  }).outputText;
}

// A `require()` inside a CommonJS module does not pass through registerHooks,
// so the hook above cannot resolve or compile the extensionless relative
// imports of the CommonJS sources it serves. Node's own TypeScript support
// loads an exactly named `.ts` file in strip-only mode, which rejects the
// namespaces these sources use. Registering the extension lets the ordinary
// CommonJS resolver find `name.ts` for `require("name")` and gives that module
// the same compilation as the import path.
createRequire(import.meta.url).extensions[".ts"] = (module, filename) => {
  module._compile(compileCommonjs(filename), filename);
};

registerHooks({
  load(url, context, nextLoad) {
    // These owners emit CommonJS. Preserve their dependency export conditions,
    // __dirname and require cache while compiling the authored source in units.
    if (
      url.endsWith(".ts") &&
      commonjsSources.some((prefix) => url.startsWith(prefix))
    ) {
      const filename = fileURLToPath(url);
      return {
        format: "commonjs",
        shortCircuit: true,
        source: compileCommonjs(filename),
      };
    }
    return load(url, context, nextLoad);
  },
  resolve(specifier, context, nextResolve) {
    if (specifier === "@ttsc/unplugin/api")
      return resolve(
        fileURLToPath(
          new URL("../packages/unplugin/src/api.ts", import.meta.url),
        ),
        context,
        nextResolve,
      );
    if (specifier === "@ttsc/wasm")
      return resolve(
        fileURLToPath(
          new URL("../packages/wasm/src/index.ts", import.meta.url),
        ),
        context,
        nextResolve,
      );
    if (specifier === "ttsc" || specifier.startsWith("ttsc/"))
      return resolve(
        specifier,
        {
          ...context,
          // Authored-source units may import owners that the filtered install
          // did not link. Resolve this workspace package through its actual
          // public export map, rather than requiring an incidental parent link.
          parentURL: new URL("../packages/ttsc/package.json", import.meta.url)
            .href,
          conditions: [...context.conditions, "types"],
        },
        nextResolve,
      );
    return resolve(specifier, context, nextResolve);
  },
});
process.setSourceMapsEnabled(true);

// A unit program's run allocates under its own temporary root, which the next
// run sweeps if this one dies before removing it.
if (process.argv[1]) {
  const tests = fileURLToPath(new URL("../tests/", import.meta.url));
  const relative = path.relative(tests, path.resolve(process.argv[1]));
  if (/^test-[^\\/]+[\\/]src[\\/]index\.ts$/.test(relative)) {
    const { TestRunRoot } = await import("../tests/utils/src/TestRunRoot.ts");
    TestRunRoot.bind();
  }
}
