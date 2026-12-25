import { tokTypes, tokenizer } from "acorn";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { isClosingLineComment } from "./isClosingLineComment";
import { skipComments } from "./skipComments";

/**
 * Rewrite a recognized trailing source-map line comment to inline metadata,
 * anchoring native source paths to file URLs while preserving qualified URLs. A
 * supplied single-source anchor overrides its map entry; this is lexical
 * attribution rather than a check that the referenced source exists.
 *
 * Ttsx runs tsgo-built JavaScript under the ORIGINAL `.ts` source URL. When the
 * owning tsconfig emits external maps, their relative URL belongs to the emit
 * directory rather than the served source URL. Reading and embedding metadata
 * avoids that relative lookup after temporary emits are removed. Actual Node,
 * coverage-tool, debugger and editor interpretation remains their boundary.
 *
 * Re-inlining supported normalized string-source maps under the same source
 * anchor preserves the rewritten bytes. This adapter does not validate every
 * source-map semantic shape or authenticate a cross-process cache population.
 *
 * Reuse requires unchanged emission mode, served text, source anchor, map
 * location and bytes. The cache retains at most 128 entries. Individual map
 * sizes are not capped. A CommonJS source that an ES module imports is served
 * twice, once to link its importer and once to run. Node links a whole graph
 * before it runs any of it, so all those modules lie between the two. Beyond
 * the limit a module only pays for its rewrite again.
 *
 * Only actual trailing line comments are rewritten. Strings, templates and
 * regular-expression contents cannot supply a directive; unsupported lexical
 * input is left for the runtime loader to diagnose.
 *
 * @param source - The emitted JavaScript text served under the source URL.
 * @param emittedFile - On-disk path of the emitted `.js`, used to find its map.
 * @param sourceFile - Real path of the `.ts` source the emit was built from.
 * @param compilerEmitted - The text is a runtime emit, whose producer always
 *   writes its own source-map directive as the last line. That line is then a
 *   real comment without lexing the whole module, which every served module
 *   paid on every run (samchon/ttsc#1852).
 * @evidence contracts/common.md#principled-implementation Acorn comment boundaries distinguish a real trailing directive from literal contents. Metadata uses supplied lexical anchors; parse failures, non-object maps, invalid index sections and unsupported lexical input retain the source. This is not complete source-map schema validation.
 * @evidence contracts/common.md#clear-and-simple-design The serve boundary coordinates input-equivalent reuse, while helpers separate URL decoding, file reading and source anchoring; external map validity is checked before returning cached JavaScript.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Canonical sibling-map fallback follows compiler emit layout and missing-map removal addresses a dangling reference; no cached filename alone substitutes for current source or map contents.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain source-URL execution, idempotence, cache equivalence and retention limits; parameters distinguish emitted and original-source paths.
 * @evidence contracts/portability.md#os-neutral-implementation Node path resolution supplies native emitted coordinates to the selected physical or bundled reader, and pathToFileURL encodes source paths; qualified map URLs retain protocol identity without filesystem case rewriting.
 * @evidence contracts/performance.md#efficient-algorithms Work includes regex matching, optional full-source Acorn lexing, delegated map reads, JSON/base64 conversion and recursive section/source normalization with path-text costs. No universal linear-time or depth bound is asserted. Equal-source entries reuse lexical recognition; matching entries avoid rewriting after current map-data validation.
 * @evidence contracts/performance.md#reuse-equivalent-work Absolute native locations capture cwd-sensitive emitted/source anchors, while exact source text shares lexical recognition. Freshly read JSON and the location it came from validate the rewrite, so moving a map or editing it invalidates the previous result.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The module owns a 128-entry insertion-ordered LRU and evicts its oldest entry after a miss; retained bytes still depend on individual source/map sizes, and process exit releases the remaining cache.
 */
export function inlineServedSourceMap(
  source: string,
  emittedFile: string | undefined,
  sourceFile: string | undefined,
  readFile: (file: string) => string | null = readFileOrNull,
  compilerEmitted = false,
): string {
  if (emittedFile === undefined) {
    return source;
  }
  const emittedPath = path.resolve(emittedFile);
  const sourcePath =
    sourceFile === undefined ? undefined : path.resolve(sourceFile);
  const previous = inlineCache.get(emittedPath);
  const cached =
    previous?.source === source && previous.compilerEmitted === compilerEmitted
      ? previous
      : undefined;
  const match =
    cached !== undefined
      ? cached.match
      : compilerEmitted
        ? SOURCE_MAPPING_URL.exec(source)
        : trailingSourceMapComment(source);
  const url = match?.[1]?.trim();
  // Inline bytes are fixed by the served text. An external map can change
  // independently, even when the compiler emitted exactly the same script.
  const map = !url
    ? null
    : cached !== undefined && url.startsWith("data:")
      ? cached.map
      : readSourceMap(url, emittedPath, readFile);
  if (
    cached !== undefined &&
    cached.sourceFile === sourcePath &&
    cached.map?.json === map?.json &&
    cached.map?.anchor === map?.anchor
  ) {
    inlineCache.delete(emittedPath);
    inlineCache.set(emittedPath, cached);
    return cached.rewritten;
  }
  const rewritten = rewrite(source, sourcePath, match, map, compilerEmitted);
  inlineCache.delete(emittedPath);
  inlineCache.set(emittedPath, {
    compilerEmitted,
    source,
    sourceFile: sourcePath,
    match,
    map,
    rewritten,
  });
  if (inlineCache.size > 128) {
    inlineCache.delete(inlineCache.keys().next().value!);
  }
  return rewritten;
}

/** Recent rewrites. External map bytes are checked again before reuse. */
const inlineCache = new Map<
  string,
  {
    compilerEmitted: boolean;
    source: string;
    sourceFile: string | undefined;
    match: RegExpExecArray | null;
    map: ReturnType<typeof readSourceMap>;
    rewritten: string;
  }
>();

/**
 * Trailing `//# sourceMappingURL=<url>` (or legacy `//@`) magic comment.
 * Without the s flag, a dot stops at every JavaScript line terminator.
 * Require the whole line before scanning trailing blanks so the two scans
 * cannot divide a long run of spaces at every possible position (#3049).
 */
const SOURCE_MAPPING_URL =
  /\/\/[#@] sourceMappingURL=(.*)(?!.)[ \t\r\n\u2028\u2029]*$/;

/**
 * The same comment with nothing but white space and other comments behind it,
 * such as the footer a bundler appends. The rewrite drops them with the old
 * directive.
 */
function lastSourceMapComment(source: string): RegExpExecArray | null {
  for (let before = source.length; before >= 0; ) {
    const start = Math.max(
      source.lastIndexOf("//# sourceMappingURL=", before),
      source.lastIndexOf("//@ sourceMappingURL=", before),
    );
    if (start < 0) return null;
    const directive = /\/\/[#@] sourceMappingURL=(.*)/y;
    directive.lastIndex = start;
    const match = directive.exec(source)!;
    // Inside a block comment it is no directive, and one before it can be.
    if (
      !match[1]!.includes("*/") &&
      skipComments(source, directive.lastIndex) === source.length
    )
      return match;
    before = source.lastIndexOf("/*", start) - 1;
  }
  return null;
}

/**
 * Locate a real trailing line comment without treating string/regex text as
 * code.
 */
function trailingSourceMapComment(source: string): RegExpExecArray | null {
  const candidate = lastSourceMapComment(source);
  if (candidate === null) return null;
  if (isClosingLineComment(source, candidate.index)) return candidate;
  let recognized = false;
  try {
    const lexer = tokenizer(source, {
      ecmaVersion: "latest",
      sourceType: "module",
      onComment(block, _text, start) {
        if (!block && start === candidate.index) recognized = true;
      },
    });
    while (lexer.getToken().type !== tokTypes.eof) {
      // Lexing supplies comment boundaries without allocating an AST.
    }
  } catch {
    // Optional mapping cannot replace the actual loader's syntax diagnostics.
    return null;
  }
  return recognized ? candidate : null;
}
function rewrite(
  source: string,
  sourceFile: string | undefined,
  match: RegExpExecArray | null,
  map: ReturnType<typeof readSourceMap>,
  compilerEmitted: boolean,
): string {
  if (match === null) {
    return source;
  }
  const url = match[1]!.trim();
  if (url.length === 0) {
    return source;
  }
  if (map === null) {
    // The referenced map cannot be read (an external ref whose sibling is
    // missing). Strip the dangling comment so Node does not cache the script
    // with `data: null` and misattribute coverage; leave an already-inline
    // `data:` map untouched since it is self-contained.
    return url.startsWith("data:")
      ? source
      : source.slice(0, match.index).replace(/\r?\n$/, "");
  }
  const anchored =
    (compilerEmitted && sourceFile !== undefined
      ? anchorCompilerMap(map.json, sourceFile)
      : null) ?? anchorMap(map.json, path.dirname(map.anchor), sourceFile);
  if (anchored === null) {
    return source;
  }
  return `${source.slice(0, match.index)}//# sourceMappingURL=data:application/json;charset=utf-8;base64,${Buffer.from(anchored, "utf8").toString("base64")}`;
}

/**
 * The head of a map TypeScript-Go writes for one source. The names and mappings
 * after it do not depend on where the source lies.
 */
const COMPILER_MAP_HEAD =
  /^(\{"version":3,"file":"(?:[^"\\]|\\.)*",)(?:"sourceRoot":"(?:[^"\\]|\\.)*",)?"sources":\["(?:[^"\\]|\\.)*"\](?=,"names":)/;

/**
 * Anchor the map of a runtime emit at its head, or `null` for another form.
 *
 * Every served module pays this in every process, and parsing the whole map
 * cost more the longer its mappings were (samchon/ttsc#2520).
 */
function anchorCompilerMap(json: string, sourceFile: string): string | null {
  const head = COMPILER_MAP_HEAD.exec(json);
  return head === null
    ? null
    : `${head[1]!}"sources":[${JSON.stringify(pathToFileURL(sourceFile).href)}]${json.slice(head[0].length)}`;
}

/** Read map JSON and retain the path that owns its relative source entries. */
function readSourceMap(
  url: string,
  emittedFile: string,
  readFile: (file: string) => string | null,
): { json: string; anchor: string } | null {
  if (url.startsWith("data:")) {
    const json = decodeDataUri(url);
    return json === null ? null : { json, anchor: emittedFile };
  }
  const direct = path.resolve(path.dirname(emittedFile), url);
  const fromRef = readFile(direct);
  if (fromRef !== null) {
    return { json: fromRef, anchor: direct };
  }
  // tsgo names the comment after the emit basename; fall back to the canonical
  // sibling path when the comment's relative form does not resolve on disk.
  const sibling = `${emittedFile}.map`;
  if (sibling === direct) return null;
  const json = readFile(sibling);
  return json === null ? null : { json, anchor: sibling };
}

/** Decode a `data:application/json[;base64],...` source-map URI to its JSON. */
function decodeDataUri(url: string): string | null {
  const comma = url.indexOf(",");
  if (comma === -1) {
    return null;
  }
  const meta = url.slice(0, comma);
  if (!meta.includes("application/json")) {
    return null;
  }
  const payload = url.slice(comma + 1);
  try {
    return meta.includes(";base64")
      ? Buffer.from(payload, "base64").toString("utf8")
      : decodeURIComponent(payload);
  } catch {
    return null;
  }
}

/** Parse the map and absolutize its `sources`. */
function anchorMap(
  json: string,
  mapDir: string,
  sourceFile: string | undefined,
): string | null {
  let map: {
    sources?: unknown;
    sourceRoot?: unknown;
    [key: string]: unknown;
  };
  try {
    map = JSON.parse(json) as typeof map;
  } catch {
    return null;
  }
  if (map === null || typeof map !== "object" || Array.isArray(map)) {
    return null;
  }
  try {
    absolutizeMap(map, mapDir, sourceFile);
  } catch {
    // A URL root that cannot resolve its relative entries must retain the
    // original metadata rather than silently become a native path.
    return null;
  }
  return JSON.stringify(map);
}

/**
 * Normalize each embedded map without inventing root-level sources for an
 * index.
 */
function absolutizeMap(
  map: { sources?: unknown; sourceRoot?: unknown; [key: string]: unknown },
  mapDir: string,
  sourceFile: string | undefined,
): void {
  if (Array.isArray(map.sections)) {
    for (const section of map.sections) {
      const child: unknown = section?.map;
      if (child === null || typeof child !== "object" || Array.isArray(child))
        throw new Error("unsupported external source-map section");
      // Sections can describe different originals; use each map's own anchor.
      absolutizeMap(child as typeof map, mapDir, undefined);
    }
  } else {
    map.sources = absolutizeSources(map, mapDir, sourceFile);
    // Absolute source URLs no longer use their former relative root.
    delete map.sourceRoot;
  }
}

/**
 * Map each entry of the source map's `sources` to an absolute `file://` URL.
 *
 * Tsgo's per-file emit is 1:1, so a single source is the served file itself and
 * resolves to the real on-disk `sourceFile` the serve path already knows — the
 * most reliable anchor. A map that somehow carries several sources (or is
 * consumed without a known source file) has each relative entry resolved
 * against the map's own directory and `sourceRoot`, exactly where tsgo computed
 * them from; entries that are already absolute URLs pass through unchanged.
 */
function absolutizeSources(
  map: { sources?: unknown; sourceRoot?: unknown },
  mapDir: string,
  sourceFile: string | undefined,
): string[] {
  const sources = Array.isArray(map.sources) ? map.sources : [];
  if (sources.length === 1 && sourceFile !== undefined) {
    return [pathToFileURL(sourceFile).href];
  }
  const sourceRoot = typeof map.sourceRoot === "string" ? map.sourceRoot : "";
  return sources.map((entry) => {
    if (typeof entry !== "string") {
      return String(entry);
    }
    if (path.isAbsolute(entry)) {
      return pathToFileURL(entry).href;
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(entry)) {
      return entry;
    }
    if (
      !path.isAbsolute(sourceRoot) &&
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(sourceRoot)
    ) {
      return new URL(
        entry,
        sourceRoot.endsWith("/") ? sourceRoot : `${sourceRoot}/`,
      ).href;
    }
    return pathToFileURL(path.resolve(mapDir, sourceRoot, entry)).href;
  });
}

function readFileOrNull(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}
