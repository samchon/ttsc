import fs from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { load, resolve, store } from "./typescript-loader.mjs";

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
  .concat(new URL("../benchmarks/evidence/src/", import.meta.url).href);

const RE_EXPORT_STAR =
  /__exportStar\(require\(("[^"]+"|'[^']+')\)\s*,\s*exports\)/g;
const exportNameCache = new Map();

function transpileCommonjs(filename) {
  return store.transpile(filename, {
    module: "CommonJS",
    esModuleInterop: true,
  });
}

function typescriptReExportTarget(filename, specifier) {
  if (!specifier.startsWith(".")) return undefined;
  const base = path.resolve(path.dirname(filename), specifier);
  const extensions = [".ts", ".tsx", ".mts", ".cts"];
  const javascript = base.match(/\.(?:js|mjs|cjs)$/);
  if (javascript !== null) {
    for (const extension of extensions) {
      const candidate = base.slice(0, -javascript[0].length) + extension;
      if (fs.existsSync(candidate)) return candidate;
    }
    return undefined;
  }
  for (const extension of extensions) {
    if (fs.existsSync(base + extension)) return base + extension;
  }
  for (const extension of extensions) {
    const index = path.join(base, `index${extension}`);
    if (fs.existsSync(index)) return index;
  }
  return undefined;
}

function directExportNames(output) {
  const names = new Set();
  for (const match of output.matchAll(
    /(?:^|[^\w$.])exports\.([A-Za-z_$][\w$]*)\s*=|Object\.defineProperty\(exports,\s*["']([^"']+)["']/g,
  )) {
    const name = match[1] ?? match[2];
    if (name !== "__esModule" && name !== "default") names.add(name);
  }
  return names;
}

function collectExportNames(filename, visiting = new Set()) {
  const cached = exportNameCache.get(filename);
  if (cached !== undefined) return cached;
  if (visiting.has(filename)) return [];
  visiting.add(filename);
  const output = transpileCommonjs(filename);
  const names = directExportNames(output);
  for (const match of output.matchAll(RE_EXPORT_STAR)) {
    const target = typescriptReExportTarget(filename, match[1].slice(1, -1));
    if (target === undefined) continue;
    for (const name of collectExportNames(target, visiting)) names.add(name);
  }
  visiting.delete(filename);
  const result = [...names];
  exportNameCache.set(filename, result);
  return result;
}

// Node discovers a CommonJS module's ESM named exports from static `exports`
// patterns and re-export resolution. Its re-export resolution does not follow
// authored extensionless TypeScript targets, so lower each `export * from`
// into explicit live getters here; runtime requires still resolve through the
// registered `.ts` extension below.
function rewriteCommonJsReExports(filename, source) {
  // Few modules have an `export *`, so the others are not searched for names.
  let used;
  let ordinal = 0;
  return source.replace(RE_EXPORT_STAR, (match, literal) => {
    const specifier = literal.slice(1, -1);
    const target = typescriptReExportTarget(filename, specifier);
    if (target === undefined) return match;
    used ??= directExportNames(source);
    const binding = `__ttscReexport${ordinal++}`;
    const lines = [`var ${binding} = require(${literal});`];
    for (const name of collectExportNames(target)) {
      if (used.has(name)) continue;
      used.add(name);
      const access = /^[A-Za-z_$][\w$]*$/.test(name)
        ? `.${name}`
        : `[${JSON.stringify(name)}]`;
      lines.push(
        `Object.defineProperty(exports, ${JSON.stringify(name)}, { enumerable: true, get: function () { return ${binding}${access}; } });`,
      );
    }
    // On one line, so that the source map still fits the lines below.
    return lines.join(" ");
  });
}

/** The URL that begins every module of this checkout. */
const CHECKOUT = new URL("../", import.meta.url).href;
const PACKAGES_DIR = fileURLToPath(new URL("../packages/", import.meta.url));
const { statSync } = fs;

/**
 * Redirect a specifier from inside the checkout targeting
 * `packages/<owner>/lib/<subpath>.js` (or `.mjs`/`.cjs`) to its authored
 * `packages/<owner>/src/<subpath>.ts` (or `.tsx`) when running workspace unit
 * tests before a build.
 */
function authoredSourceOfBuiltLib(specifier, parentURL) {
  if (!parentURL?.startsWith(CHECKOUT)) return undefined;
  let target;
  if (specifier.startsWith("."))
    target = path.resolve(path.dirname(fileURLToPath(parentURL)), specifier);
  else if (path.isAbsolute(specifier)) target = path.resolve(specifier);
  else if (specifier.startsWith("file:")) target = fileURLToPath(specifier);
  else return undefined;
  const relative = path.relative(PACKAGES_DIR, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  const segments = relative.split(path.sep);
  if (segments.length < 3 || segments[1] !== "lib") return undefined;
  const stem = path
    .join(PACKAGES_DIR, segments[0], "src", ...segments.slice(2))
    .replace(/\.(?:js|mjs|cjs)$/, "");
  for (const extension of [".ts", ".tsx"]) {
    const candidate = `${stem}${extension}`;
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile())
      return candidate;
  }
  return undefined;
}

const UNTRANSFORMED_TYPIA = new URL(
  "./untransformed-typia.cjs",
  import.meta.url,
);
const REQUIRE_UNTRANSFORMED_TYPIA = `require(${JSON.stringify(
  fileURLToPath(UNTRANSFORMED_TYPIA),
)})`;

// The graph client judges every wire value by guards the transform generates.
// Its units run an authored guard instead, which a unit of its own holds to the
// same declarations.
const GENERATED_GUARD = fileURLToPath(
  new URL("../packages/graph/src/internal/GraphWireGuard.ts", import.meta.url),
);
const AUTHORED_GUARD = fileURLToPath(
  new URL(
    "../tests/test-graph/src/internal/authoredWireGuard.ts",
    import.meta.url,
  ),
);

function compileCommonjs(filename) {
  return rewriteCommonJsReExports(
    filename,
    transpileCommonjs(filename === GENERATED_GUARD ? AUTHORED_GUARD : filename),
  ).replaceAll('require("typia")', () => REQUIRE_UNTRANSFORMED_TYPIA);
}

/** Whether an authored ES module imports typia, which no unit transforms. */
function importsTypia(specifier, { conditions, parentURL }) {
  return (
    specifier === "typia" &&
    [...(conditions ?? [])].includes("import") &&
    !parentURL?.includes("/node_modules/")
  );
}

// A `require()` inside a CommonJS module does not pass through registerHooks,
// so the hook above cannot resolve or compile the extensionless relative
// imports of the CommonJS sources it serves. Node's own TypeScript support
// loads an exactly named `.ts` file in strip-only mode, which rejects the
// namespaces these sources use. Registering the extension lets the ordinary
// CommonJS resolver find `name.ts` for `require("name")` and gives that module
// the same compilation as the import path.
const { extensions } = createRequire(import.meta.url);
extensions[".ts"] = extensions[".tsx"] = (module, filename) => {
  module._compile(compileCommonjs(filename), filename);
};

function serve(url, context, nextLoad) {
  // These owners emit CommonJS. Preserve their dependency export conditions,
  // __dirname and require cache while compiling the authored source in units.
  if (
    /\.tsx?$/.test(url) &&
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
}

/** The JavaScript that an import of an authored source runs in the units. */
export function compileSource(filename) {
  return serve(pathToFileURL(filename).href, {}, (url) => {
    throw new Error(`The unit loader compiles no ${url}`);
  }).source;
}

/** The hooks of this loader; a unit that hands its thread over ends them. */
export const hooks = registerHooks({
  load: serve,
  resolve(specifier, context, nextResolve) {
    if (importsTypia(specifier, context))
      return nextResolve(UNTRANSFORMED_TYPIA.href, context);
    const authored = authoredSourceOfBuiltLib(specifier, context.parentURL);
    if (authored !== undefined) return resolve(authored, context, nextResolve);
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
    // A module outside the checkout is a fixture of a case, which gets what the
    // fixture installed, or nothing.
    if (
      (specifier === "ttsc" || specifier.startsWith("ttsc/")) &&
      context.parentURL?.startsWith(CHECKOUT)
    )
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
