import { parse, tokTypes, tokenizer } from "acorn";
import NativeModule, { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

import { isClosingLineComment } from "../isClosingLineComment";
import { skipComments } from "../skipComments";

/**
 * Give a hook-served CommonJS module its own source-aware require function.
 *
 * Node's module-local require binding is writable. Adapting that binding keeps
 * the shared module cache and callable loader while leaving Node's resolver and
 * global extension registry untouched. Source maps account for the inserted
 * first-line columns; directive and hashbang semantics remain those of the
 * body.
 *
 * @evidence contracts/common.md#principled-implementation The public load boundary supplies CommonJS source and its wrapper binding; an owned function delegates loading to createRequire's shared native cache. Acorn identifies real directives and comments before inserting bootstrap syntax.
 * @evidence contracts/common.md#clear-and-simple-design One namespace owns the source bootstrap and the function it installs; the runtime installer supplies its existing source-resolution policy.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the served module's local binding changes. No foreign resolver, module cache entry or global extension handler is replaced.
 * @evidence contracts/common.md#meaningful-documentation Native prose describes binding ownership, public loader delegation and source-location preservation; members distinguish installation policy from per-module adaptation.
 * @evidence contracts/portability.md#os-neutral-implementation createRequire consumes the native module filename and pathToFileURL encodes map source identity; filesystem case decisions stay with the supplied runtime resolver.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups operations; source and function construction describe their processing costs below.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Runtime and Node cache owners decide evaluation reuse; the namespace does not cache transformed bodies.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Operations own their retained callback and per-module function lifetimes.
 */
export namespace CommonJsRuntimeSource {
  /**
   * Install the runtime's resolution policy before loading user modules. The
   * capability owner also selects whether direct module API consumers need an
   * owned createRequire view; native hook-complete runtimes keep Node's API.
   *
   * @evidence contracts/common.md#principled-implementation The callback receives Node's original resolver and actual module filename, keeping successful native resolutions authoritative. The supplied actual hook capability selects the owned API view, rather than an OS or version-name exception.
   * @evidence contracts/common.md#clear-and-simple-design Installation stores one policy; per-module factories do not duplicate runtime project or descriptor-observation logic.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The callback is owned state and does not replace any Node method.
   * @evidence contracts/common.md#meaningful-documentation The native purpose states the ordering prerequisite and policy owner.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Storing the supplied callback accesses no filesystem, process or path representation; the resolver and per-module factory own those boundaries.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Assigning a callback selects no input-processing algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Policy installation does not authorize sharing a compiled result.
   * @evidence contracts/performance.md#bound-retention-and-release-resources This helper instance retains one replaceable policy; its installation-owned global symbol slot retains the factory even if its CommonJS cache entry is removed. No per-request history or native handle is added.
   */
  export function configure(
    policy: Resolver,
    adaptModuleApi: boolean = false,
  ): void {
    resolve = policy;
    moduleApiAdapted = adaptModuleApi;
    factories[FACTORY_KEY] = create;
    (globalThis as unknown as Record<symbol, unknown>)[MODULE_KEY] =
      moduleFacade;
  }

  /**
   * The address that serves an owned view of Node's module API in place of
   * `node:module`, for runtimes whose native createRequire.resolve does not
   * consult hooks. {@link moduleSource} gives what is served there.
   *
   * A `require` and an `import` get different addresses, because Node gives
   * them different things: the API itself, and a namespace of its names. An ES
   * module could give a `require` the API only by one more export, which every
   * module that re-exports `node:module` would then pass on.
   *
   * @param parent The module that asks. The served ES module asks for Node's
   *   own API and gets no address.
   * @param required Whether a `require` asks, by the condition of its request.
   * @evidence contracts/common.md#principled-implementation Node names the kind of a request by its conditions, and each kind gets the module format in which Node itself answers it.
   * @evidence contracts/common.md#clear-and-simple-design The namespace that owns the served modules decides about their addresses, and the hook only forwards its request.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither form carries a name for the other one, and only the served module's own import reaches past it.
   * @evidence contracts/common.md#meaningful-documentation Native prose states why there are two addresses and which request gets none.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The addresses are private URLs that no filesystem resolves.
   * @evidence contracts/performance.md#efficient-algorithms At most one comparison of two texts.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The choice costs no more than a kept answer.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function moduleAddress(
    parent: string | undefined,
    required: boolean,
  ): string | undefined {
    if (required) return REQUIRED_URL;
    return parent === IMPORTED_URL ? undefined : IMPORTED_URL;
  }

  /**
   * What the load hook serves at an address of {@link moduleAddress}, or
   * undefined for any other one.
   *
   * The view delegates construction and every unrelated member to Node. Its
   * createRequire returns the same source-aware callable used by served
   * CommonJS modules; Node's original exports and module cache are untouched.
   * The ES module exports the names Node's own has and no other one.
   *
   * WARNING: do not serve an ES module to a `require`. It has a default export,
   * so Node would build a facade for it, where Node 24 can abort.
   *
   * @evidence contracts/common.md#principled-implementation The load hook supplies these module bodies. A process-owned symbol supplies the shared facade without assigning a foreign property.
   * @evidence contracts/common.md#clear-and-simple-design CommonJS and ESM module API consumers share one facade and one require construction policy.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The facade is an owned callable view, not a replacement of Node's builtin exports or private resolver.
   * @evidence contracts/common.md#meaningful-documentation The native comment states delegation, unchanged native ownership and why a require gets no ES module.
   * @evidence contracts/portability.md#os-neutral-implementation Public createRequire validates native paths and file URLs before the adapter converts the accepted anchor.
   * @evidence contracts/performance.md#efficient-algorithms The fixed module bodies retain no source population and the process owns one facade.
   * @evidence contracts/performance.md#reuse-equivalent-work One facade preserves identity across served consumers; Node continues to own evaluated-module reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The installed runtime retains one facade and symbol slot, with no per-request history or native handles.
   */
  export function moduleSource(
    url: string,
  ): { format: "commonjs" | "module"; source: string } | undefined {
    if (url === REQUIRED_URL)
      return {
        format: "commonjs",
        source: `module.exports=require("node:vm").runInThisContext(${MODULE_EXPRESSION});`,
      };
    if (url === IMPORTED_URL)
      return {
        format: "module",
        source: `export * from "node:module"; import { runInThisContext } from "node:vm"; const owned=runInThisContext(${MODULE_EXPRESSION}); export const createRequire=owned.createRequire; export const Module=owned; export default owned;`,
      };
    return undefined;
  }

  /**
   * Construct an owned require sharing the original live extension registry.
   *
   * Node's loader and every native require share this registration object.
   * Copying it hides later registrations, replacements and deletions from one
   * side; source-extension advertisement belongs to runtime installation.
   *
   * @evidence contracts/common.md#principled-implementation createRequire loads through Node's shared CommonJS cache; copied public properties preserve cache/main access, and the original registry reference preserves the public extension-registration contract across later edits. Missing original metadata falls back to the native registry.
   * @evidence contracts/common.md#clear-and-simple-design The callable and resolve member share one filename anchor; source recovery remains in the configured policy.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Construction assigns only the owned function's properties, adds no extension capability and replaces no foreign handler or private loader slot. Runtime installation separately advertises its supported CommonJS source extensions.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains why live registry identity is required and assigns advertisement to the installation owner.
   * @evidence contracts/portability.md#os-neutral-implementation The public createRequire API takes the native filename; no OS-name or path-string case heuristic is introduced.
   * @evidence contracts/performance.md#efficient-algorithms Construction copies P public require properties and creates a native filename-anchored require without traversing or allocating another extension registry. Calls delegate native resolution, module evaluation/cache work or the configured resolver; their cost is not bounded by property count.
   * @evidence contracts/performance.md#reuse-equivalent-work Callable loading delegates to Node's CommonJS cache; the configured resolve policy remains a distinct per-call operation, not a cached result of constructing the function.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The evaluated module owns the returned function and captured filename/native require. Cache, main and extension-registry references share Node or original-require state; the factory adds no registry copy, historical module collection or native handle.
   */
  export function create(
    original: NodeJS.Require,
    filename: string,
  ): NodeJS.Require {
    const native = createRequire(filename);
    const owned = ((specifier: string) => {
      const loaded = native(specifier);
      if (
        moduleApiAdapted &&
        (specifier === "node:module" || specifier === "module") &&
        loaded === NativeModule
      )
        return moduleFacade;
      return loaded;
    }) as NodeJS.Require;
    Object.assign(owned, native, original);
    owned.resolve = ((specifier: string, options?: { paths?: string[] }) =>
      resolve(
        native.resolve,
        specifier,
        options,
        filename,
      )) as NodeJS.RequireResolve;
    owned.resolve.paths = native.resolve.paths;
    owned.cache = original.cache ?? native.cache;
    owned.extensions = original.extensions ?? native.extensions;
    return owned;
  }

  /**
   * Whether a module evaluated by Node's CommonJS loader can notice the owned
   * require, so that its text has to be prepared.
   *
   * The owned require differs from Node's own in two answers: `resolve`, and
   * the module API that `require("module")` gives. A call with any other
   * literal specifier, and the `main`, `cache` and `extensions` members, are
   * the same on both, and `typeof` of the name itself and the word in prose
   * reach neither. Every other appearance of the name can carry the function to
   * a place that asks for one of the two, and so can a direct `eval`. So can
   * the wrapper's `arguments`, handed on or indexed, unless the module starts
   * in strict mode: there they keep Node's require whatever the binding holds.
   * The text is not lexed: a name inside a comment or a string only prepares a
   * module that did not need it.
   *
   * WARNING (samchon/ttsc#2496): every CommonJS module of a program, installed
   * packages included, was parsed and given a rebuilt source map on each run.
   *
   * @param source The module's text.
   * @evidence contracts/common.md#principled-implementation The two answers in which the owned require differs from Node's own decide; every appearance of the name that the text does not prove harmless prepares the module.
   * @evidence contracts/common.md#clear-and-simple-design One predicate over the text, asked by the loader lanes in which Node itself supplies a complete require.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No package name or location exempts a module.
   * @evidence contracts/common.md#meaningful-documentation The prose names the two differences, the uses that reach neither, and the cost this removes.
   * @evidence contracts/portability.md#os-neutral-implementation Only JavaScript text is read.
   * @evidence contracts/performance.md#efficient-algorithms At most four scans of the text stop at the first appearance that needs preparation, without tokens or a tree.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Node loads a module once in a process, so its text is asked about once.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The predicate keeps nothing.
   */
  export function observable(source: string): boolean {
    return (
      OBSERVING_REQUIRE.test(source) ||
      /\beval\s*\(/.test(source) ||
      (OBSERVING_ARGUMENTS.test(source) && !startsStrict(source))
    );
  }

  /**
   * Insert the local bootstrap without changing lines or directive semantics. A
   * module that declares its own top-level require function keeps that binding.
   * Flat and embedded indexed JSON maps preserve their source coordinates.
   * Base64/charset and percent-encoded inline payloads are decoded; unusable
   * payloads, inspected map shapes or first-column encodings fall back to an
   * identity map. This is not validation of every source-map field, and
   * optional metadata failures do not become executable-syntax failures.
   *
   * @evidence contracts/common.md#principled-implementation Acorn's CommonJS grammar identifies directive prologues, hoisted require declarations and actual trailing source-map comments. Flat mappings or indexed section offsets shift generated columns on exactly the insertion line, preserving original locations. Optional malformed or externally indexed maps do not become executable-syntax failures.
   * @evidence contracts/common.md#clear-and-simple-design Source adaptation constructs one prefix and one corresponding map adjustment; evaluation stays with Node rather than a second interpreter.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The bootstrap reads an installation-owned symbol factory through the public VM context API, independently of mutable require.cache entries and user wrapper declarations. User-owned hoisted require functions are left intact.
   * @evidence contracts/common.md#meaningful-documentation Native prose states line/directive preservation and the user-owned binding exception.
   * @evidence contracts/portability.md#os-neutral-implementation JSON quotes the installation key and actual native filename; the filename becomes a file URL only for source-map identity, preserving native and protocol spelling separately.
   * @evidence contracts/performance.md#efficient-algorithms Parsing, comments, source copying and construction scale with B source bytes and M decoded JSON/map text and sections. Recursive indexed-map processing uses nesting-dependent stack without a configured depth cap; a fallback first line adds C exact-column segments. Returned source contains encoded map bytes as well as the body.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Node's evaluation owner calls this operation once for each loaded body; this function retains no mutable-source cache.
   * @evidence contracts/performance.md#bound-retention-and-release-resources AST, comments and map data end with this call, scaling with source and map bytes; the returned body belongs to the loader. The installation owns one process-lifetime factory slot per helper location, replaced by configure without retaining body history.
   */
  export function prepare(source: string, filename: string): string {
    const facts = promptFacts(source) ?? parsedFacts(source);
    if (facts === undefined || facts.userRequire) return source;
    const { strict, directive } = facts;
    const firstBreak = /\r\n|[\r\n\u2028\u2029]/.exec(source);
    if (source.startsWith("#!") && firstBreak === null) return source;
    const offset = source.startsWith("#!")
      ? firstBreak!.index + firstBreak![0].length
      : 0;
    const line = offset === 0 ? 0 : 1;
    factories[FACTORY_KEY] ??= create;
    const factoryExpression = `globalThis[Symbol.for(${JSON.stringify(FACTORY_NAME)})]`;
    const header = `${strict ? '"use strict";' : ""}require=require("node:vm").runInThisContext(${JSON.stringify(factoryExpression)})(require,${JSON.stringify(filename)});`;
    const map =
      directive === undefined
        ? undefined
        : adjustedInlineMap(directive.uri, line, header.length);
    let body = source;
    let shifted = map;
    if (map !== undefined) {
      body = source.slice(0, directive!.start) + source.slice(directive!.end);
    } else {
      const rows = Array(source.split(/\r\n|[\r\n\u2028\u2029]/).length).fill(
        "A",
      );
      const first = source
        .slice(offset)
        .split(/\r\n|[\r\n\u2028\u2029]/, 1)[0]!;
      rows[line] =
        encodeColumn(header.length) +
        "A" +
        encodeColumn(line) +
        "A" +
        ",CAAC".repeat(first.length);
      shifted = {
        version: 3,
        names: [],
        sources: [pathToFileURL(filename).href],
        sourcesContent: [source],
        mappings: rows.join(";"),
      };
    }
    return (
      body.slice(0, offset) +
      header +
      body.slice(offset) +
      "\n//# sourceMappingURL=data:application/json;base64," +
      Buffer.from(JSON.stringify(shifted)).toString("base64")
    );
  }
}

/** What the bootstrap insertion needs to know about one module's text. */
interface IModuleFacts {
  /** The module declares its own top-level `require` function. */
  userRequire: boolean;

  /** Its directive prologue contains `use strict`. */
  strict: boolean;

  /** The last source-map comment, when only comments stand behind it. */
  directive: { start: number; end: number; uri: string } | undefined;
}

/**
 * Facts from a complete CommonJS parse; exact for any JavaScript the parser
 * knows. Text it refuses has none: Node runs it unchanged or reports its
 * error.
 */
function parsedFacts(source: string): IModuleFacts | undefined {
  const comments: Array<{ end: number; start: number; text: string }> = [];
  let program: ReturnType<typeof parse>;
  try {
    program = parse(source, {
      ecmaVersion: "latest",
      sourceType: "commonjs",
      onComment: (_block, text, start, end) =>
        comments.push({ end, start, text }),
    });
  } catch {
    return undefined;
  }
  let strict = false;
  for (const node of program.body) {
    if (node.type !== "ExpressionStatement" || !("directive" in node)) break;
    if (node.directive === "use strict") strict = true;
  }
  return {
    userRequire: program.body.some(
      (node) =>
        node.type === "FunctionDeclaration" && node.id?.name === "require",
    ),
    strict,
    directive: closingDirective(source, comments),
  };
}

/** The last source-map comment of `comments` with only comments behind it. */
function closingDirective(
  source: string,
  comments: ReadonlyArray<{ end: number; start: number; text: string }>,
): IModuleFacts["directive"] {
  let rest = source.length;
  for (let index = comments.length - 1; index >= 0; index--) {
    const { start, end, text } = comments[index]!;
    if (source.slice(end, rest).trim() !== "") return undefined;
    const uri = /^\s*[#@]\s*sourceMappingURL\s*=\s*(\S+)\s*$/.exec(text)?.[1];
    if (uri !== undefined) return { start, end, uri };
    rest = start;
  }
  return undefined;
}

/**
 * The same facts without parsing the whole module (samchon/ttsc#1852);
 * undefined when the text leaves one of them open, and the parse decides.
 *
 * A module that declares its own `require` function has the two words side by
 * side, or a comment behind the first. The prologue is read token by token
 * until its first other statement. A source-map comment on a line of its own is
 * the last comment by its shape. One with comments behind it, such as the
 * footer of a bundler, needs the parse.
 */
function promptFacts(source: string): IModuleFacts | undefined {
  if (/\bfunction\b\s*(?:\*\s*)?(?:require\b|\/[/*])/.test(source))
    return undefined;
  let strict = false;
  try {
    const lexer = tokenizer(source, { ecmaVersion: "latest" });
    for (;;) {
      const literal = lexer.getToken();
      if (literal.type !== tokTypes.string) break;
      const end = lexer.getToken();
      // `"a" + b` is no directive, and one without a semicolon ends where the
      // next line starts another statement. The exact parse decides the rest.
      const last =
        end.type === tokTypes.eof ||
        ((end.type === tokTypes.name ||
          (end.type.keyword !== undefined &&
            end.type !== tokTypes._in &&
            end.type !== tokTypes._instanceof)) &&
          /[\r\n\u2028\u2029]/.test(source.slice(literal.end, end.start)));
      if (!last && end.type !== tokTypes.semi) return undefined;
      // A directive is its raw text: an escaped `"use\x20strict"` is not one.
      const raw = source.slice(literal.start + 1, literal.end - 1);
      if (raw === "use strict") strict = true;
      if (last) break;
    }
  } catch {
    return undefined;
  }
  const directive =
    /\/\/([#@][ \t]*sourceMappingURL[ \t]*=.*)(?!.)[ \t\r\n\u2028\u2029]*$/.exec(
      source,
    );
  if (
    directive === null
      ? endsInComments(source)
      : !isClosingLineComment(source, directive.index)
  )
    return undefined;
  return {
    userRequire: false,
    strict,
    directive:
      directive === null
        ? undefined
        : closingDirective(source, [
            {
              start: directive.index,
              end: directive.index + 2 + directive[1]!.length,
              text: directive[1]!,
            },
          ]),
  };
}

/**
 * Whether the last text shaped like a source-map comment can have nothing but
 * comments behind it, or lies in a comment behind the real one.
 */
function endsInComments(source: string): boolean {
  const directive = /sourceMappingURL\s*=\s*[^\s*]+[ \t]*(?:\*\/)?/y;
  directive.lastIndex = Math.max(source.lastIndexOf("sourceMappingURL"), 0);
  if (!directive.test(source)) return false;
  const end = skipComments(source, directive.lastIndex);
  return end === source.length || source.startsWith("*/", end);
}

/** Whether the first token, behind comments, is the directive `use strict`. */
function startsStrict(source: string): boolean {
  const start = skipComments(
    source,
    source.startsWith("#!") ? source.search(/[\r\n\u2028\u2029]|$/) : 0,
  );
  if (!/^(?:"use strict"|'use strict')$/.test(source.slice(start, start + 12)))
    return false;
  const next = skipComments(source, start + 12);
  return (
    source[next] === ";" ||
    (/[\r\n\u2028\u2029]/.test(source.slice(start + 12, next)) &&
      /^(?!in\b|instanceof\b)[A-Za-z_$]/.test(source.slice(next, next + 11)))
  );
}

/**
 * An appearance of `require` that can ask the owned function for what Node's
 * own does not answer alike ({@link CommonJsRuntimeSource.observable}). One
 * exemption is prose: no operator but `in`, `instanceof` and `of` puts a word
 * behind the name on its line. The last is `typeof require`, unless a member, a
 * call or a comment that can hide one follows.
 */
const OBSERVING_REQUIRE =
  /\brequire\b(?!\s*\(\s*(?:"(?!(?:node:)?module")[^"\\\r\n]*"|'(?!(?:node:)?module')[^'\\\r\n]*')\s*\)|\s*\.\s*(?:main|cache|extensions)\b|[ \t]+(?!(?:in|instanceof|of)\b)[A-Za-z]|(?<=\btypeof[ \t]{1,3}require)(?!\s*(?:[.([`/]|\?\.)))/;

/** An appearance of `arguments` that is not its length or another literal index. */
const OBSERVING_ARGUMENTS =
  /\barguments\b(?!\s*(?:\.\s*length\b|\[\s*(?:0|[2-9]|[1-9]\d+)\s*\]))/;

type Resolver = (
  native: NodeJS.RequireResolve,
  specifier: string,
  options: { paths?: string[] } | undefined,
  filename: string,
) => string;
let resolve: Resolver = (native, specifier, options) =>
  native(specifier, options);
let moduleApiAdapted = false;
// The installed hooks outlive individual CommonJS cache entries. This owned
// symbol retains one factory per helper location without mutating Node's cache.
const FACTORY_NAME = `ttsc.CommonJsRuntimeSource:${__filename}`;
const FACTORY_KEY = Symbol.for(FACTORY_NAME);
const MODULE_NAME = `ttsc.CommonJsRuntimeSource.module:${__filename}`;
const MODULE_KEY = Symbol.for(MODULE_NAME);
const MODULE_EXPRESSION = JSON.stringify(
  `globalThis[Symbol.for(${JSON.stringify(MODULE_NAME)})]`,
);
// The kind stands last, so that the addresses have no file extension: Node's
// CommonJS loader would hand one to the handler registered for it.
const MODULE_URL = `ttsc:owned-module:${encodeURIComponent(__filename)}`;
const REQUIRED_URL = `${MODULE_URL}:require`;
const IMPORTED_URL = `${MODULE_URL}:import`;
// The owned callable retains Node's constructor and static API semantics. Its
// properties are copied by descriptor, so reflective reads of createRequire see
// the owned function rather than escaping its policy. Its prototype is Node's
// own object, or `module instanceof Module` would fail and a patch of a method
// there would reach no module (samchon/ttsc#2738).
const moduleFacade = function (this: unknown, ...args: unknown[]): unknown {
  return new.target === undefined
    ? Reflect.apply(NativeModule, this, args)
    : Reflect.construct(NativeModule, args, new.target);
} as unknown as typeof NativeModule;
for (const key of Reflect.ownKeys(NativeModule))
  Object.defineProperty(
    moduleFacade,
    key,
    Object.getOwnPropertyDescriptor(NativeModule, key)!,
  );
Object.defineProperty(moduleFacade, "createRequire", {
  ...Object.getOwnPropertyDescriptor(NativeModule, "createRequire"),
  value: (anchor: string | URL): NodeJS.Require => {
    const native = createRequire(anchor);
    const filename =
      anchor instanceof URL || anchor.startsWith("file:")
        ? fileURLToPath(anchor)
        : anchor;
    return CommonJsRuntimeSource.create(native, filename);
  },
});
Object.defineProperty(moduleFacade, "Module", {
  ...Object.getOwnPropertyDescriptor(NativeModule, "Module"),
  value: moduleFacade,
});
const factories = globalThis as unknown as Record<
  symbol,
  typeof CommonJsRuntimeSource.create | undefined
>;
const BASE64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Encode one nonnegative source-map VLQ column or line delta. */
function encodeColumn(value: number): string {
  let remaining = value * 2;
  let output = "";
  do {
    const digit = remaining % 32;
    remaining = Math.floor(remaining / 32);
    output += BASE64[digit + (remaining ? 32 : 0)];
  } while (remaining);
  return output;
}

/**
 * Shift only the first generated column; subsequent segment deltas are
 * relative.
 */
function shiftFirstColumn(row: string, amount: number): string {
  let value = 0;
  let power = 1;
  let index = 0;
  let digit: number;
  do {
    digit = BASE64.indexOf(row[index++]!);
    if (digit < 0)
      throw new Error("ttsx: malformed CommonJS source map column");
    value += (digit % 32) * power;
    power *= 32;
  } while (digit >= 32);
  if (value % 2 !== 0)
    throw new Error("ttsx: negative CommonJS source map column");
  return encodeColumn(value / 2 + amount) + row.slice(index);
}

/**
 * Decode optional JSON metadata; malformed maps must not reject valid
 * JavaScript.
 */
function adjustedInlineMap(
  uri: string,
  line: number,
  amount: number,
): Record<string, unknown> | undefined {
  const match = /^data:application\/json((?:;[^,]*)?),([\s\S]*)$/i.exec(uri);
  if (match === null) return undefined;
  try {
    const json = /(?:^|;)base64(?:;|$)/i.test(match[1]!)
      ? Buffer.from(match[2]!, "base64").toString("utf8")
      : decodeURIComponent(match[2]!);
    const map: unknown = JSON.parse(json);
    if (!shiftMapLine(map, line, amount)) return undefined;
    return map as Record<string, unknown>;
  } catch {
    // Source-map comments are optional debug metadata, not executable syntax.
    return undefined;
  }
}

/** Shift one generated line in a flat map or its recursively indexed sections. */
function shiftMapLine(value: unknown, line: number, amount: number): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const map = value as Record<string, unknown>;
  if (map.version !== 3) return false;
  if (typeof map.mappings === "string") {
    const rows = map.mappings.split(";");
    if (rows[line]) rows[line] = shiftFirstColumn(rows[line]!, amount);
    map.mappings = rows.join(";");
    return true;
  }
  if (!Array.isArray(map.sections)) return false;
  for (const value of map.sections) {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return false;
    const section = value as Record<string, unknown>;
    const offset = section.offset as
      | { line?: unknown; column?: unknown }
      | undefined;
    if (
      offset === undefined ||
      offset === null ||
      !Number.isSafeInteger(offset.line) ||
      !Number.isSafeInteger(offset.column) ||
      (offset.line as number) < 0 ||
      (offset.column as number) < 0
    )
      return false;
    const start = offset.line as number;
    if (!shiftMapLine(section.map, line - start, start < line ? amount : 0))
      return false;
    if (start === line) {
      // Section columns affect their first line alone, exactly as the prefix does.
      offset.column = (offset.column as number) + amount;
    }
  }
  return true;
}
