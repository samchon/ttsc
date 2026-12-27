/**
 * Keeps what the TypeScript loaders derive from a source file between
 * processes.
 *
 * Every test worker, and every Node child a test starts, runs the authored
 * sources through a loader. Compiling them again in each of those processes
 * cost more than most tests, so the loaders ask this store first and load the
 * TypeScript compiler only for a source it has no answer for.
 *
 * An answer holds while the file's text, the derivation and the TypeScript
 * version are the same. One file and one derivation own one entry, which a new
 * text overwrites, so the store grows with the number of sources and not with
 * the number of edits. An entry carries digests of its source and its content:
 * a torn, truncated or foreign one is a miss, which is why writers need neither
 * a lock nor a rename. A store that cannot be written only costs compilation.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Some unit cases count or replace `fs` calls. The loader must neither appear
// in their counts nor run through their replacements.
const { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } = fs;

/** Changes when the entry layout or a derivation below changes. */
const REVISION = 3;

/** The store the loaders share, inside the checkout's ignored cache folder. */
export function openTranspileStore() {
  const require = createRequire(import.meta.url);
  const checkout = fileURLToPath(new URL("../", import.meta.url));
  return createTranspileStore({
    checkout,
    directory: path.join(
      checkout,
      "node_modules",
      ".cache",
      "ttsc-test-modules",
    ),
    version: JSON.parse(
      readFileSync(require.resolve("typescript/package.json"), "utf8"),
    ).version,
    load: () => require("typescript"),
  });
}

/**
 * Create a store for the sources of one checkout.
 *
 * @param props.checkout Root whose sources may be stored. Files outside it, or
 *   in one of its dependency and cache folders, are temporary fixtures: they
 *   are derived every time, because their random names would never be reused.
 * @param props.directory Folder that holds the entries.
 * @param props.version Version of the compiler `load` returns.
 * @param props.load Loads the TypeScript compiler API; called on the first miss
 *   of the process and never again.
 */
export function createTranspileStore({ checkout, directory, version, load }) {
  const generation = `typescript-${version}-r${REVISION}`;
  let compiler;

  const derive = (filename, derivation, produce) => {
    const source = readFileSync(filename, "utf8");
    const compute = () => produce((compiler ??= load()), source);
    if (!isStored(checkout, filename)) return compute();
    const entry = path.join(
      directory,
      generation,
      digest(`${derivation}\0${filename}`),
    );
    const identity = digest(source);
    const stored = readEntry(entry, identity);
    if (stored !== undefined) return stored;
    const content = compute();
    writeEntry(directory, generation, entry, identity, content);
    return content;
  };

  return {
    /**
     * Compile one module with TypeScript's single-file transpiler, with its
     * source map inlined. JSX becomes calls of the runtime that React exports.
     *
     * The map leaves the source out. Node decodes every map when it loads the
     * module, and reads the source from its file for the rare error it prints.
     *
     * @param filename Absolute path of the source.
     * @param options `module` as a `ts.ModuleKind` name, and whether CommonJS
     *   output wraps imports with `esModuleInterop`.
     */
    transpile(filename, { module, esModuleInterop = false }) {
      return derive(
        filename,
        `transpile:${module}:${esModuleInterop}`,
        (ts, source) =>
          ts.transpileModule(source, {
            compilerOptions: {
              esModuleInterop,
              inlineSourceMap: true,
              jsx: ts.JsxEmit.ReactJSX,
              module: ts.ModuleKind[module],
              target: ts.ScriptTarget.ESNext,
            },
            fileName: filename,
          }).outputText,
      );
    },

    /** Whether the source has an import, export or other module syntax. */
    isModule(filename) {
      return (
        derive(filename, "is-module", (ts, source) =>
          String(
            ts.createSourceFile(filename, source, ts.ScriptTarget.ESNext)
              .externalModuleIndicator !== undefined,
          ),
        ) === "true"
      );
    },
  };
}

function isStored(checkout, filename) {
  const relative = path.relative(checkout, filename);
  if (path.isAbsolute(relative)) return false;
  const segments = relative.split(path.sep);
  return (
    segments[0] !== ".." &&
    !segments.includes("node_modules") &&
    !segments.includes(".cache")
  );
}

/** The stored content, or `undefined` unless both digests confirm it. */
function readEntry(entry, identity) {
  let text;
  try {
    text = readFileSync(entry, "utf8");
  } catch {
    return undefined;
  }
  const end = text.indexOf("\n");
  const content = text.slice(end + 1);
  return text.slice(0, end) === `${identity} ${digest(content)}`
    ? content
    : undefined;
}

function writeEntry(directory, generation, entry, identity, content) {
  try {
    // The first entry of a generation retires the generations before it.
    if (mkdirSync(path.dirname(entry), { recursive: true }) !== undefined)
      for (const name of readdirSync(directory))
        if (name !== generation)
          rmSync(path.join(directory, name), { recursive: true, force: true });
    writeFileSync(entry, `${identity} ${digest(content)}\n${content}`);
  } catch {
    // The caller already has the content; the next process compiles it again.
  }
}

function digest(text) {
  return createHash("sha256").update(text).digest("hex");
}
