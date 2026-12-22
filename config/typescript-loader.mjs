/**
 * Module hooks for the repository's own TypeScript tooling: the test suites,
 * the benchmark harnesses, and the scripts `node-strip-types.cjs` runs.
 *
 * `resolve` accepts the extensionless relative specifiers those sources use
 * (one declaration per file). `load` compiles each `.ts`, `.mts` and `.cts`
 * module with the TypeScript compiler's single-file transpiler, so the
 * namespaces, enums, and parameter properties the repository's conventions use
 * run on every supported Node. The output comes from the transpile store, so a
 * process loads the compiler only for a source that changed. Node 26 removed
 * `--experimental-transform-types` and the `transform` mode of
 * `module.stripTypeScriptTypes`, and its type stripping rejects that syntax, so
 * Node alone can no longer run these sources (samchon/ttsc#1574).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { openTranspileStore } from "./transpile-store.mjs";

const extensions = [".ts", ".js", ".mjs", ".cjs"];

// Unit cases replace `fs` functions; the loader keeps the original ones.
const { readFileSync, statSync } = fs;

/** The transpile store of this process, shared with the unit loader. */
export const store = openTranspileStore();

/** Bind the ordinary E2E entry before its native carrier inherits it. */
export async function initializeTestEnvironment() {
  if (!process.argv[1]) return;
  let entry;
  try {
    entry = fs.realpathSync.native(path.resolve(process.argv[1]));
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return;
    throw error;
  }
  const ordinaryEntry = fs.realpathSync.native(
    fileURLToPath(new URL("../tests/test-e2e/src/index.ts", import.meta.url)),
  );
  if (entry !== ordinaryEntry) return;
  // The selection below points TEMP, TMP and TMPDIR into the checkout for every
  // descendant. Scenarios that model a project outside any workspace allocate
  // under the parent this run inherited instead (samchon/ttsc#1731).
  process.env.E2E_INHERITED_TMPDIR ??= os.tmpdir();
  const { TestProject } = await import("../tests/utils/src/TestProject.ts");
  TestProject.configureTemporaryEnvironment();
  // One root per run under that parent, swept once its owner is gone.
  const { TestRunRoot } = await import("../tests/utils/src/TestRunRoot.ts");
  TestRunRoot.bind();
}

/**
 * Serve every TypeScript module compiled, for `import` and `require()` alike.
 *
 * The hooks are registered with `module.registerHooks`, whose synchronous hooks
 * also see `require()`: `@nestia/e2e`'s CommonJS build loads each test file
 * through `require()`, which asynchronous `module.register` hooks never see.
 * The source is read here rather than taken from `nextLoad`, because Node's
 * default load may already type-strip it to detect its format, and stripping
 * rejects the syntax this hook exists to compile.
 */
export function load(url, context, nextLoad) {
  if (!url.startsWith("file:")) return nextLoad(url, context);
  const filename = fileURLToPath(url);
  const format = typescriptFormat(filename);
  if (format === undefined) return nextLoad(url, context);
  return {
    format,
    shortCircuit: true,
    source: store.transpile(filename, {
      module: format === "module" ? "ESNext" : "CommonJS",
    }),
  };
}

/**
 * Resolve an extensionless relative specifier to its source file.
 *
 * An ESM import never resolves such a specifier by itself, and Node's refusal is
 * expensive: it builds an error, repeats the lookup as CommonJS for a hint and
 * rewrites the stack. These sources have one such import per declaration, so
 * the file is looked up first. A `require()` finds extensions by itself, so its
 * answer comes first.
 *
 * An authored source needs no answer of Node at all. No link lies among these
 * folders, so the file found is the module, for `import` and `require()` alike.
 */
export function resolve(specifier, context, nextResolve) {
  const base = isExtensionlessFileSpecifier(specifier)
    ? resolveBasePath(specifier, context.parentURL)
    : undefined;
  const url = base === undefined ? undefined : authoredSource(base);
  if (url !== undefined) return { url, shortCircuit: true };
  // `require()` resolves filesystem paths and refuses a `file:` URL, while an
  // ESM import needs a URL for a Windows drive path.
  if (hasCondition(context, "require"))
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      const source = base === undefined ? undefined : findSource(base);
      if (source === undefined) throw error;
      return nextResolve(source, context);
    }
  const source =
    base === undefined || isFile(base) ? undefined : findSource(base);
  if (source !== undefined)
    return nextResolve(pathToFileURL(source).href, context);
  return nextResolve(
    isWindowsAbsoluteFileSpecifier(specifier)
      ? pathToFileURL(specifier).href
      : specifier,
    context,
  );
}

/**
 * The URL of the authored source an extensionless path names, or `undefined`
 * outside the authored folders and where only Node can answer.
 *
 * Several modules import the same source, and none moves while a process runs,
 * so each is looked up once. A path without a source is asked again.
 */
function authoredSource(base) {
  const known = authoredSources.get(base);
  if (known !== undefined) return known;
  if (!isAuthored(base) || isFile(base)) return undefined;
  const source = findSource(base);
  if (source === undefined) return undefined;
  const { href } = pathToFileURL(source);
  authoredSources.set(base, href);
  return href;
}

const authoredSources = new Map();

/** Whether a hook context carries `condition`, given as an array or a set. */
function hasCondition(context, condition) {
  for (const entry of context.conditions ?? [])
    if (entry === condition) return true;
  return false;
}

/**
 * The module format Node gives a TypeScript file, or `undefined` for any other
 * file: `.mts` is ESM and `.cts` CommonJS; a `.ts` follows the nearest
 * `package.json` `"type"`, and without one, whether it has module syntax.
 */
function typescriptFormat(filename) {
  if (filename.endsWith(".d.ts")) return undefined;
  switch (path.extname(filename)) {
    case ".mts":
      return "module";
    case ".cts":
      return "commonjs";
    case ".ts":
      break;
    default:
      return undefined;
  }
  const type = packageType(path.dirname(filename));
  if (type === "module" || type === "commonjs") return type;
  return store.isModule(filename) ? "module" : "commonjs";
}

/**
 * Create the lookup of the `"type"` in the nearest `package.json` at or above a
 * folder.
 *
 * @param isLasting Whether a folder's answer holds for the whole process. A
 *   fixture can gain a manifest later, so its answer is read every time.
 * @param read The manifest of exactly this folder, or `undefined` without one.
 */
export function createPackageTypes(isLasting, read) {
  const known = new Map();
  return function typeOf(directory) {
    if (known.has(directory)) return known.get(directory);
    const manifest = read(directory);
    const parent = path.dirname(directory);
    let type;
    if (manifest !== undefined) type = manifest.type;
    else if (parent !== directory) type = typeOf(parent);
    if (isLasting(directory)) known.set(directory, type);
    return type;
  };
}

const checkout = fileURLToPath(new URL("../", import.meta.url));
const AUTHORED =
  /^(?:benchmarks|packages|tests)[\\/][^\\/]+[\\/]src(?:[\\/]|$)/;

/** Whether a normalized absolute path lies in a source folder of this checkout. */
function isAuthored(file) {
  return (
    file.startsWith(checkout) && AUTHORED.test(file.slice(checkout.length))
  );
}

const packageType = createPackageTypes(isAuthored, (directory) => {
  const manifest = path.join(directory, "package.json");
  if (!isFile(manifest)) return undefined;
  try {
    return JSON.parse(readFileSync(manifest, "utf8")) ?? {};
  } catch {
    return {};
  }
});

function isWindowsAbsoluteFileSpecifier(specifier) {
  return process.platform === "win32" && /^[a-zA-Z]:[\\/]/.test(specifier);
}

function isExtensionlessFileSpecifier(specifier) {
  if (isWindowsAbsoluteFileSpecifier(specifier)) {
    return path.extname(specifier) === "";
  }
  if (specifier.startsWith(".") || specifier.startsWith("/")) {
    return path.extname(specifier) === "";
  }
  if (specifier.startsWith("file:")) {
    return path.extname(fileURLToPath(specifier)) === "";
  }
  return false;
}

function resolveBasePath(specifier, parentURL) {
  if (specifier.startsWith("file:")) return fileURLToPath(specifier);
  if (specifier.startsWith("/")) return specifier;

  const parent =
    parentURL && parentURL.startsWith("file:")
      ? path.dirname(fileURLToPath(parentURL))
      : process.cwd();
  return path.resolve(parent, specifier);
}

/** The first file an extensionless path can mean, or `undefined`. */
function findSource(base) {
  for (const extension of extensions)
    for (const stem of [base, base + path.sep + "index"])
      if (isFile(stem + extension)) return stem + extension;
  return undefined;
}

function isFile(file) {
  try {
    // A missing candidate is the common answer, so it must not cost an error.
    return statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}
