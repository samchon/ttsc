"use strict";
/**
 * The inputs one module resolution reads, recorded where a JavaScript program
 * is evaluated to produce something ttsc caches: a plugin descriptor, a utility
 * plugin's config file.
 *
 * The evaluator runs in a process of its own, so it reports what it read as a
 * set of inputs, each with the hash of its content (`null` when absent), its
 * physical path, and the proof that it held still while it was read. An input
 * that did not hold still is reported without a hash, and a cache then proves
 * nothing by it. Every evaluator that records resolution inputs takes the rule
 * from this one file: ttsc reads it in, and a Go plugin embeds it
 * (`resolutioninputs.Recorder`).
 *
 * An input is a path whose change can change the answer: what the resolver
 * could have preferred over the file it selected, the manifests it decided by,
 * and that file. A search is therefore observed in the resolver's own order,
 * before the resolver runs, and ends at the first file, because nothing after
 * that file was read. A search that finds no file ends nowhere, and all of it
 * is an input. What an observed path already implies is not repeated: nothing
 * is below a directory that does not exist, and a package whose manifest has
 * `exports` selects by that manifest alone. Recording every spelling any
 * resolver might try instead made one descriptor thousands of inputs, almost
 * all of them absent, that every later load proved again.
 *
 * A recorded answer is proven when the recorded state gives it and nothing else
 * could have been there while it was made. Four rules decide that, for every
 * request alike:
 *
 * 1. What exists is read once, before its first use, and has to keep its content,
 *    its name and its place from that reading until the evaluation ends. This
 *    holds for every directory and link above it too. Equal content at both
 *    ends is no evidence, because another folder can take a name for a moment.
 *    The stamps are: a rename moves the change time of what it moves and the
 *    entries of the directory around it. An entry a directory gains moves the
 *    times of that directory alone, so another program's files cost nothing. A
 *    directory and its parent that both gained an entry look like a rename that
 *    an entry followed. Their stamps decide nothing then, and rule 4 does.
 * 2. What is absent leaves no stamp of its own, and a search passes through
 *    directories other programs write to, so a new entry there must not
 *    withdraw the proof. The answer is the evidence: when the recorded state
 *    explains it, a file that was there for a moment would have changed it.
 * 3. An answer the recorded state does not explain was made from another state, or
 *    by a resolver of the program's own: a failure although a file was found,
 *    or a file no search contains. Every spelling is an input then. What is
 *    absent proves something only below a directory whose entries have not
 *    moved since that one request began, and so does what is first read after
 *    it.
 * 4. Where the stamps of a directory decide nothing, the program's own answers do
 *    (samchon/ttsc#2897). Another folder in its place matters only by what was
 *    read from it. So an input keeps its proof when the recorded state gives
 *    each answer it took part in and no other: the one file the search offers,
 *    under the conditions of the request, and the bytes and the format Node
 *    loaded. An input with any other use needs the stamps, and so does a
 *    selected file whose loading nobody saw.
 *
 * A module that is loaded is compared with the record in any case
 * (samchon/ttsc#2885). One that no resolution selected becomes an input, and a
 * format that the recorded manifests do not give withdraws their proof. A hook
 * the program registers itself can answer both steps before this recorder is
 * asked, so it leaves the record incomplete.
 *
 * A stamp is evidence only when it is older than the reading it is compared
 * from by more than a tick of the clock that wrote it, because two changes in
 * one tick leave one stamp. A file system that keeps no change time gives
 * none.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");

/** The state a directory input is recorded with, whatever it holds. */
const DIRECTORY_STATE = crypto
  .createHash("sha256")
  .update("ttsc:host-input:directory\0")
  .digest("hex");

/** The TypeScript sources a JavaScript specifier can be served from. */
const TYPESCRIPT_SUBSTITUTIONS = new Map([
  [".js", [".ts", ".tsx"]],
  [".jsx", [".tsx"]],
  [".mjs", [".mts"]],
  [".cjs", [".cts"]],
]);

/** Every extension a supported evaluator serves beside the ones it probes. */
const SERVED_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".node",
];

/**
 * The registry CommonJS probes in key order, read while a program can extend
 * it.
 */
const NATIVE_EXTENSIONS = Module.createRequire(process.execPath).extensions;

/** The order Bun's resolver probes, which its extension registry does not state. */
const BUN_EXTENSIONS = [".tsx", ".jsx", ".ts", ".mjs", ".js", ".cjs", ".json"];

/** The extensions this runtime probes now, in order. */
function hostExtensions() {
  return process.versions.bun === undefined
    ? Object.keys(NATIVE_EXTENSIONS)
    : BUN_EXTENSIONS;
}

/** Read an observed regular file without waiting on a substituted POSIX FIFO. */
function readObservedRegularFile(file) {
  if (process.platform === "win32") return fs.readFileSync(file);
  const descriptor = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NONBLOCK,
  );
  try {
    return fs.fstatSync(descriptor).isFile()
      ? fs.readFileSync(descriptor)
      : undefined;
  } finally {
    fs.closeSync(descriptor);
  }
}

function missingPathError(error) {
  return !!error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

/**
 * Physical path selected by a candidate, or `null` while it is unresolved.
 * Absent paths (`ENOENT` or `ENOTDIR`) stop after one `lstat` without walking
 * `realpath`.
 */
function realpathCandidate(file) {
  try {
    fs.lstatSync(file);
  } catch (error) {
    if (missingPathError(error)) return null;
  }
  try {
    return fs.realpathSync.native(file);
  } catch {
    return null;
  }
}

/** An absolute path or file URL as a path, or `undefined`. */
function asFile(value) {
  if (typeof value !== "string") return undefined;
  if (!value.startsWith("file:")) {
    return path.isAbsolute(value) ? path.resolve(value) : undefined;
  }
  try {
    return path.resolve(fileURLToPath(value));
  } catch {
    return undefined;
  }
}

/** Realpath or normalized lexical fallback for an absolute path/file URL. */
function selectedFile(value, realpath = fs.realpathSync.native) {
  const file = asFile(value);
  if (file === undefined) return undefined;
  try {
    return realpath(file);
  } catch {
    return file;
  }
}

/**
 * Encode physical identity for the proof envelope, using the
 * RuntimeFilesystem.realpathWitness protocol. The Go-embedded recorder has no
 * runtime dependency on the ttsc launcher.
 */
function realpathWitness(file) {
  if (process.platform === "win32") return fs.realpathSync.native(file);
  const bytes = fs.realpathSync.native(file, { encoding: "buffer" });
  const spelling = bytes.toString();
  return Buffer.from(spelling).equals(bytes)
    ? spelling
    : "/\0ttsc-raw/" + bytes.toString("base64url");
}

/**
 * Reject case-folded lexical containment unless actual filesystem identity
 * agrees.
 */
function physicallyRelative(base, selected) {
  const relative = path.relative(base, selected);
  if (
    relative === ".." ||
    relative.startsWith(".." + path.sep) ||
    path.isAbsolute(relative)
  )
    return undefined;
  if (path.resolve(base, relative) === selected) return relative;
  let ancestor = selected;
  for (const segment of relative.split(path.sep)) {
    if (segment !== "") ancestor = path.dirname(ancestor);
  }
  try {
    const left = fs.statSync(base, { bigint: true });
    const right = fs.statSync(ancestor, { bigint: true });
    return left.ino !== 0n && left.dev === right.dev && left.ino === right.ino
      ? relative
      : undefined;
  } catch {
    return undefined;
  }
}

/** Every file a resolution probes for one base, in probe order. */
function moduleCandidates(base, extensions) {
  const extension = path.extname(base).toLowerCase();
  const stem = base.slice(0, base.length - extension.length);
  return [
    base,
    ...(TYPESCRIPT_SUBSTITUTIONS.get(extension) ?? []).map(
      (candidate) => stem + candidate,
    ),
    ...extensions.map((candidate) => base + candidate),
    path.join(base, "package.json"),
    ...extensions.map((candidate) => path.join(base, "index" + candidate)),
  ];
}

/**
 * Whether a module-resolution base is the one a completed resolution selected:
 * the resolved file is the base itself, one of its probed spellings, or lies
 * inside the base as a directory. Candidates require realpath; a selected file
 * whose realpath fails retains normalized lexical spelling, so this is not a
 * certificate that every selected object was physically resolved.
 *
 * @param {string} base A package directory, or a path a specifier names.
 * @param {string | undefined} resolvedFile The selected file, a path or a file
 *   URL, or `undefined` for a resolution that failed.
 * @param {readonly string[]} extensions The extensions the resolution probes.
 * @evidence contracts/common.md#principled-implementation Selection uses candidate realpaths and actual root identity when native relative paths fold spelling; case-sensitive siblings cannot count as the selected root.
 * @evidence contracts/common.md#clear-and-simple-design The predicate owns candidate membership and delegates only file normalization and physical containment.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Native filesystem identity supplies the case exception; no platform-name assumption or expected package answer is substituted.
 * @evidence contracts/common.md#meaningful-documentation JSDoc distinguishes candidate realpaths, selected lexical fallback and failed-resolution absence, with separate parameter prose and tags.
 * @evidence contracts/portability.md#os-neutral-implementation Node native path and realpath APIs handle separators; ambiguous folded containment requires nonzero device/inode identity rather than assuming Windows is insensitive.
 * @evidence contracts/performance.md#efficient-algorithms The complete candidate array is constructed before scanning until selection. Absent candidates stop after one lstat before native realpath; path/extension text, native selected and present-candidate realpaths, relative containment, optional ancestor identity stats and candidate directory stats contribute work; fixed loop steps do not bound filesystem resolution cost.
 * @evidence contracts/performance.md#reuse-equivalent-work Each candidate canonicalization is reused for equality and containment within the call; mutable filesystem selection is not cached across evaluations.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Candidate arrays and synchronous stat values are call-local and no descriptor remains retained.
 */
function moduleResolutionBaseSelects(base, resolvedFile, extensions) {
  const selected = selectedFile(resolvedFile);
  if (selected === undefined) return false;
  for (const candidate of moduleCandidates(path.resolve(base), extensions)) {
    const canonical = realpathCandidate(candidate);
    if (canonical === null) continue;
    try {
      const relative = physicallyRelative(canonical, selected);
      if (
        relative !== undefined &&
        (relative === "" ||
          (fs.statSync(canonical).isDirectory() &&
            relative !== ".." &&
            !relative.startsWith(".." + path.sep) &&
            !path.isAbsolute(relative)))
      ) {
        return true;
      }
    } catch {
      // A missing candidate selects nothing.
    }
  }
  return false;
}

/** Whether a specifier names a path rather than a package. */
function isLocal(specifier) {
  return (
    specifier.startsWith(".") ||
    specifier.startsWith("file:") ||
    path.isAbsolute(specifier)
  );
}

/**
 * The paths one text names: the text itself, which is what `require` reads, and
 * the path it has as a URL, which is what `import` and every package map read.
 * A URL ends before its query, and one with an encoded separator or a broken
 * escape names no file.
 */
function readings(text) {
  const pathname = text.replace(/[?#].*$/s, "");
  if (pathname === "" || /%2f|%5c/i.test(pathname)) return [text];
  try {
    return [...new Set([text, decodeURIComponent(pathname)])];
  } catch {
    return [text];
  }
}

/** The bases a relative, absolute, or file URL specifier names. */
function localBases(specifier, parentFile) {
  if (specifier.startsWith("file:")) return [fileURLToPath(specifier)];
  const directory = path.dirname(parentFile);
  return readings(specifier).map((reading) => path.resolve(directory, reading));
}

/** The TypeScript spellings a JavaScript file can be served from. */
function typescriptSources(file) {
  const extension = path.extname(file);
  const stem = file.slice(0, file.length - extension.length);
  return (TYPESCRIPT_SUBSTITUTIONS.get(extension.toLowerCase()) ?? []).map(
    (candidate) => stem + candidate,
  );
}

/**
 * What tells one entry from another, as `HostInputMetadataSignatures.identity`
 * does it. A directory is told by what it is, not by the times and size its
 * entries move.
 */
function entryIdentity(stats) {
  const identity = [stats.dev, stats.ino, stats.mode];
  if (!stats.isDirectory())
    identity.push(stats.size, stats.mtimeNs, stats.ctimeNs);
  return identity.join(":");
}

/**
 * What a path names now, with the metadata of its entry and of its link target.
 * The metadata exposes a content-preserving replacement, and is `undefined`
 * where it cannot be taken: a broken link's own metadata would not move when
 * its target appears. `changed` moves when the entry is renamed or replaced and
 * when the content of a file moves, and `entries` with the entries of a
 * directory.
 */
function inspect(file) {
  let link;
  let target;
  try {
    link = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (link === undefined) return { kind: "missing" };
    target = link.isSymbolicLink() ? fs.statSync(file, { bigint: true }) : link;
  } catch (error) {
    return link === undefined && missingPathError(error)
      ? { kind: "missing" }
      : { kind: "other", link: link !== undefined };
  }
  return {
    kind: target.isFile()
      ? "file"
      : target.isDirectory()
        ? "directory"
        : "other",
    link: target !== link,
    metadata: `${entryIdentity(link)}:${entryIdentity(target)}`,
    changed:
      target.isDirectory() || link.ctimeNs > target.ctimeNs
        ? link.ctimeNs
        : target.ctimeNs,
    entries: target.mtimeNs,
  };
}

/**
 * Whether a stamp shows that nothing changed between it and `at`, both in
 * nanoseconds. Clocks stamp in steps of up to some sixteen milliseconds, and a
 * file system that keeps whole seconds rounds by up to two of them.
 */
function shows(stamp, at) {
  const tick = stamp % 1_000_000_000n === 0n ? 2_000_000_000n : 20_000_000n;
  return stamp > 0n && stamp + tick < at;
}

/** Milliseconds of the system clock in the unit of a stamp. */
function nanoseconds(milliseconds) {
  return BigInt(Math.floor(milliseconds)) * 1_000_000n;
}

/** The path a link names, below the physical directory the link lies in. */
function linkTarget(file) {
  return path.resolve(
    fs.realpathSync.native(path.dirname(file)),
    fs.readlinkSync(file),
  );
}

/**
 * One pass over the filesystem after the first readings, which takes the state
 * it meets as one moment. It inspects each path once, and the next pass starts
 * afresh.
 */
function createPass(settings) {
  return { inspected: new Map(), kept: new Map(), ...settings };
}

/**
 * What a path names in one pass. Nothing is below a path the pass saw missing
 * or saw as a file, so such a path costs no inspection.
 */
function inspectWithin(pass, file) {
  let seen = pass.inspected.get(file);
  if (seen === undefined) {
    const parent = pass.inspected.get(path.dirname(file));
    seen =
      parent !== undefined && holdsNothing(parent)
        ? { kind: "missing" }
        : inspect(file);
    pass.inspected.set(file, seen);
  }
  return seen;
}

/** Whether no path can lie below what was seen. */
function holdsNothing(seen) {
  return seen.kind === "missing" || seen.kind === "file";
}

/**
 * The content of an existing path: its hash and physical path, read under the
 * metadata it was inspected with. `signature` is `undefined` when that metadata
 * moved or could not be taken, and the reading then proves nothing. A package
 * manifest keeps its text for the search that reads it.
 */
function contentOf(file, before) {
  let realpath = null;
  try {
    realpath = realpathWitness(file);
  } catch {
    // A path without a physical identity is recorded without one.
  }
  let hash = null;
  let text;
  if (before.kind === "directory") hash = DIRECTORY_STATE;
  else if (before.kind === "file")
    try {
      const bytes = readObservedRegularFile(file);
      if (bytes !== undefined) {
        hash = crypto.createHash("sha256").update(bytes).digest("hex");
        if (path.basename(file) === "package.json")
          text = bytes.toString("utf8");
      }
    } catch {
      // An unreadable file is recorded without content.
    }
  return {
    hash,
    realpath,
    signature:
      // Only a directory can publish this host fingerprint (#3343).
      !(before.kind === "file" && hash === DIRECTORY_STATE) &&
      before.metadata !== undefined &&
      before.metadata === inspect(file).metadata
        ? `:${before.metadata}`
        : undefined,
    text,
  };
}

/**
 * Every string a manifest value declares under any condition, in order, with
 * what its pattern captured in place of each star.
 */
function declaredTargets(value, captured = "*") {
  if (typeof value === "string")
    return readings(value.split("*").join(captured));
  return value && typeof value === "object"
    ? Object.values(value).flatMap((item) => declaredTargets(item, captured))
    : [];
}

/**
 * The targets an `imports` or subpath `exports` map declares for one request.
 * Node's choice among the conditions and the matching patterns is not copied:
 * these are the only paths it can choose from.
 */
function mappedTargets(map, request) {
  const targets = new Set();
  if (!map || typeof map !== "object" || Array.isArray(map)) return targets;
  for (const [key, value] of Object.entries(map)) {
    if (key === request) {
      for (const target of declaredTargets(value)) targets.add(target);
      continue;
    }
    const star = key.indexOf("*");
    if (star === -1 || star !== key.lastIndexOf("*")) continue;
    const suffix = key.slice(star + 1);
    if (
      request.length < key.length ||
      !request.startsWith(key.slice(0, star)) ||
      !request.endsWith(suffix)
    )
      continue;
    const captured = request.slice(star, request.length - suffix.length);
    for (const target of declaredTargets(value, captured)) targets.add(target);
  }
  return targets;
}

/**
 * The targets a package's `exports` declares for one request, `.` or a path
 * below it. A value without subpath keys is the target of `.` itself.
 */
function exportTargets(exports, request) {
  return exports &&
    typeof exports === "object" &&
    Object.keys(exports).some((key) => key.startsWith("."))
    ? mappedTargets(exports, request)
    : new Set(declaredTargets(exports));
}

/** The target of an array whose first valid item only the resolver can tell. */
const UNDECIDED = Symbol("undecided");

/**
 * The target a value of a package map gives under `conditions`: a text, `null`
 * when it gives none, or `undefined` when no condition applies. An array gives
 * its first item that is a valid target (PACKAGE_TARGET_RESOLVE), whether or
 * not a file is there, or `UNDECIDED`. An `internal` map is one of `imports`.
 */
function conditionalTarget(value, captured, conditions, internal) {
  if (typeof value === "string") return value.split("*").join(captured);
  if (!value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string") {
        const valid = validTarget(item, internal);
        if (valid === undefined) return UNDECIDED;
        if (!valid) continue;
      }
      const target = conditionalTarget(item, captured, conditions, internal);
      if (target !== undefined && target !== null) return target;
    }
    return null;
  }
  for (const [condition, item] of Object.entries(value)) {
    if (condition !== "default" && !conditions.has(condition)) continue;
    const target = conditionalTarget(item, captured, conditions, internal);
    if (target !== undefined) return target;
  }
  return undefined;
}

/**
 * Whether Node takes a text in an array as a target or passes it over, or
 * `undefined` for the texts whose validity turns on more than their beginning:
 * a relative segment, a `node_modules` segment, an escape or a scheme.
 */
function validTarget(target, internal) {
  if (target.startsWith("./"))
    return /%|\\|\/(?:\.{0,2}|node_modules)(?:\/|$)/i.test(target)
      ? undefined
      : true;
  if (!internal || target.startsWith("../") || target.startsWith("/"))
    return false;
  return /^[^.%\\:][^%\\:]*$/.test(target) ? true : undefined;
}

/**
 * The target Node takes from an `imports` or `exports` map, after
 * PACKAGE_IMPORTS_EXPORTS_RESOLVE and PATTERN_KEY_COMPARE of its documentation
 * (https://nodejs.org/api/esm.html#resolution-algorithm-specification): the
 * exact key, or else the pattern with the longest text before its star. It is
 * asked whether the recorded state gives an answer, never which paths are
 * inputs, so whatever it leaves out costs a proof and grants none.
 */
function chosenTarget({ request, value }, conditions) {
  const internal = request.startsWith("#");
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.keys(value).some((key) => /^[.#]/.test(key))
  )
    return request === "."
      ? conditionalTarget(value, "*", conditions, internal)
      : undefined;
  if (Object.hasOwn(value, request) && !/\*|\/$/.test(request))
    return conditionalTarget(value[request], "*", conditions, internal);
  let best;
  for (const key of Object.keys(value)) {
    const star = key.indexOf("*");
    if (
      star === -1 ||
      star !== key.lastIndexOf("*") ||
      request.length < key.length ||
      !request.startsWith(key.slice(0, star)) ||
      !request.endsWith(key.slice(star + 1))
    )
      continue;
    if (
      best === undefined ||
      star > best.star ||
      (star === best.star && key.length > best.key.length)
    )
      best = { key, star };
  }
  return best === undefined
    ? undefined
    : conditionalTarget(
        value[best.key],
        request.slice(
          best.star,
          request.length - (best.key.length - best.star - 1),
        ),
        conditions,
        internal,
      );
}

/**
 * Whether the recorded state gives the answer `matches` accepts, and no other.
 * A search answers with the file it ended at, when it met no other file beside
 * the manifests. A map answers with the search of the target Node takes from
 * it.
 */
function gives(search, conditions, matches) {
  if (search.map !== undefined) {
    if (conditions === undefined) return false;
    const next = search.targets.get(chosenTarget(search.map, conditions));
    return typeof next === "string"
      ? matches(next)
      : next !== undefined && gives(next, conditions, matches);
  }
  const { outcome } = search;
  if (outcome === undefined || !matches(outcome.file)) return false;
  for (const entry of search.observed.values())
    if (
      entry.kind === "file" &&
      entry !== outcome &&
      path.basename(entry.file) !== "package.json"
    )
      return false;
  return true;
}

/**
 * Accept a path as the end of a search. An `exhaustive` search ends at none.
 * Beside a JavaScript file, a search whose importer is compiled from TypeScript
 * also observes the sources the importer can be served instead.
 */
function accepts(search, entry) {
  if (search.exhaustive || entry.kind !== "file") return false;
  search.found = true;
  search.outcome = entry;
  if (search.sources)
    for (const source of typescriptSources(entry.file)) search.look(source);
  return true;
}

/** Look for `base` with each extension, until one is a file. */
function searchExtensions(search, base) {
  return search.extensions.some((extension) =>
    accepts(search, search.look(base + extension)),
  );
}

/**
 * Look for one base as the resolver does: the path itself, its TypeScript
 * sources, each extension, then the entry its manifest names and the index of
 * the directory it is.
 */
function searchBase(search, base) {
  const found = search.look(base);
  if (
    accepts(search, found) ||
    typescriptSources(base).some((source) =>
      accepts(search, search.look(source)),
    ) ||
    searchExtensions(search, base)
  )
    return true;
  if (found.kind !== "directory") return false;
  const manifest = search.manifest(
    search.look(path.join(base, "package.json")),
  );
  for (const field of search.exhaustive ? ["module", "main"] : ["main"]) {
    const entry = manifest?.[field];
    if (typeof entry !== "string" || entry === "") continue;
    const target = path.resolve(base, entry);
    const named = search.look(target);
    if (
      accepts(search, named) ||
      searchExtensions(search, target) ||
      (named.kind === "directory" &&
        searchExtensions(search, path.join(target, "index")))
    )
      return true;
  }
  return searchExtensions(search, path.join(base, "index"));
}

/** Observe each `package.json` from `file` up to the first that exists. */
function searchScope(search, file) {
  for (let directory = path.dirname(file); ; ) {
    const manifest = search.look(path.join(directory, "package.json"));
    if (manifest.kind === "file") return manifest;
    const parent = path.dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

/** Look for a relative, absolute or file URL specifier. */
function searchLocal(search, specifier, parentFile) {
  let bases;
  try {
    bases = localBases(specifier, parentFile);
  } catch {
    // The resolver owns invalid URL spellings.
    return false;
  }
  return bases.some((base) => {
    searchScope(search, base);
    return searchBase(search, base);
  });
}

/**
 * Look for a package in the importer's own scope, which can name itself, and
 * then in each search root. A manifest with `exports` ends the search where it
 * is: the resolver answers from that map or fails, and never tries another
 * spelling or root. Each file the map declares for the request is a search of
 * its own. An exhaustive search ends at the root that holds the selected file.
 *
 * The importer's manifest is an input of this search only when it names the
 * package. Otherwise it is an input of the importer, recorded with that file.
 */
function searchPackage(search, specifier, parentFile, resolved) {
  const parts = specifier.split("/");
  const scoped = parts[0].startsWith("@") ? 2 : 1;
  if (parts.length < scoped || parts.slice(0, scoped).includes(""))
    return false;
  const name = parts.slice(0, scoped).join("/");
  const subpath = parts.slice(scoped);
  const exported = (directory, manifest) => {
    if (manifest?.exports === undefined || manifest.exports === null)
      return false;
    const request = [".", ...subpath].join("/");
    const targets = exportTargets(manifest.exports, request);
    search.declared = targets.size;
    search.map = { request, value: manifest.exports };
    for (const target of targets)
      if (target.startsWith("./")) {
        const end = search.open();
        search.targets.set(target, end);
        const entry = end.look(path.resolve(directory, target));
        if (entry.kind === "file") end.outcome = entry;
      }
    return !search.exhaustive;
  };
  const scope = searchScope({ look: search.peek }, parentFile);
  const own = scope === undefined ? undefined : search.manifest(scope);
  if (own?.name === name) {
    search.look(scope.file);
    if (exported(path.dirname(scope.file), own)) return true;
  }
  const roots = Module.createRequire(parentFile).resolve.paths(specifier) ?? [];
  for (const root of roots) {
    const directory = path.join(root, name);
    const found = search.look(directory);
    if (
      exported(
        directory,
        search.manifest(search.look(path.join(directory, "package.json"))),
      )
    )
      return true;
    if (
      (search.exhaustive || subpath.length === 0) &&
      searchBase(search, directory)
    )
      return true;
    if (
      subpath.length !== 0 &&
      found.kind === "directory" &&
      readings(subpath.join("/")).some((reading) =>
        searchBase(search, path.join(directory, reading)),
      )
    )
      return true;
    if (
      search.exhaustive &&
      moduleResolutionBaseSelects(directory, resolved, search.extensions)
    )
      return true;
  }
  return false;
}

/** Whether a search looked at the file a resolution selected. */
function reaches(search, selected) {
  for (const { file, kind } of search.observed.values())
    if (
      kind !== "missing" &&
      kind !== "directory" &&
      selectedFile(file, realpathWitness) === selected
    )
      return true;
  return false;
}

/**
 * Whether the searches of a failed resolution lead to that failure. They found
 * no file, and the resolver says so: a name is not found, or the map of a
 * package has no target for it. A map that declares targets can refuse them by
 * its conditions as well, which are not copied here.
 */
function explainsFailure(searches, error) {
  for (const { found, observed } of searches) {
    if (found) return false;
    for (const { file, kind } of observed.values())
      if (kind === "file" && path.basename(file) !== "package.json")
        return false;
  }
  const maps = searches.filter(({ declared }) => declared !== undefined);
  switch (error?.code) {
    case "MODULE_NOT_FOUND":
    case "ERR_MODULE_NOT_FOUND":
      return maps.every(({ declared }) => declared !== 0);
    case "ERR_PACKAGE_PATH_NOT_EXPORTED":
    case "ERR_PACKAGE_IMPORT_NOT_DEFINED":
      return maps.length !== 0;
    default:
      return false;
  }
}

/**
 * How many hooks the runtime has registered so far, this question among them,
 * or `undefined` when it does not tell. Node numbers the hooks it registers and
 * keeps the number on the handle it returns, from 22.15, the first release with
 * this API, on. No documented member tells it, so a handle without a number
 * proves nothing.
 */
function registeredHooks(host) {
  let probe;
  try {
    probe = host.registerHooks({});
    const [id] = Object.getOwnPropertySymbols(probe);
    const number = /\d+$/.exec(probe[id].description);
    return number === null ? undefined : Number(number[0]);
  } catch {
    return undefined;
  } finally {
    probe?.deregister();
  }
}

/** What a second pass says of a path the evaluation met. */
const MOVED = 0;
/** Only the stamps of a directory's own entries and its neighbors moved. */
const UNCLEAR = 1;
const KEPT = 2;

/** Whether two readings of one path agree and both prove their state. */
function agrees(left, right) {
  return (
    left.signature !== undefined &&
    left.signature === right.signature &&
    left.realpath === right.realpath &&
    left.hash === right.hash
  );
}

/** The name of a builtin module without its scheme. */
function builtinName(specifier) {
  return specifier.replace(/^node:/, "");
}

/**
 * Record the inputs of one evaluation.
 *
 * The caller installs its own hooks and brackets every resolution with
 * `beginResolution` and `endResolution`, and every load with `beginLoad` and
 * `endLoad`. `watchHooks` marks where the evaluation's own code begins.
 * `recordFile` records a module the evaluation loaded outside a resolution,
 * such as its entry. `finish` re-reads every input once the evaluation ended
 * and returns the record.
 *
 * Each path is read twice in an evaluation however many resolutions name it:
 * when a search first reaches it, and in `finish`. The first reading stays
 * authoritative, and a second one that differs in content, physical path,
 * metadata or the stamps of the rules above withdraws the proof instead of
 * refreshing it. What nothing on disk can show stays outside: a change on a
 * file system whose clock runs behind this one's, and a rename one records no
 * time of.
 *
 * The caller must observe every resolution through supported hooks, and call
 * `invalidateObservation` when its observation capability is incomplete.
 * Completeness is separate from per-input stability: a moved input remains in
 * the input set without a hash, even when resolution observation is complete.
 *
 * @param {{ extensions?: readonly string[]; now?: () => bigint }} [options]
 *   The extensions the host's resolution probes, in order. Omitted, they are the
 *   ones the running JavaScript runtime probes when the resolution begins.
 *   `now` is the clock the stamps are compared with, in nanoseconds, by default
 *   the system's.
 * @evidence contracts/common.md#principled-implementation Searches follow the resolver's documented order from importer scope, search roots and manifests, and end where the resolver ends. One rule decides every proof: what exists keeps its stamps from its first reading, and what is absent is proven by an answer the readings explain or by a directory that stood still while the request ran. Where a directory's stamps are ambiguous, only an input whose every answer and loaded text the readings give keeps its proof. An absent selected file proves nothing.
 * @evidence contracts/common.md#clear-and-simple-design One ledger of first readings by path backs every resolution; a search only decides which paths to read, settling which of them to keep, and one walk over the stamps which of them held.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown observations retain missing proofs and incomplete capability remains false; no expected digest or resolver monkeypatch makes reuse appear valid. A hook of the program is noticed by the number Node gives each registration, not by replacing the function that registers it.
 * @evidence contracts/common.md#meaningful-documentation JSDoc describes hook ownership, entry recording, the two readings, selected-file proof and capability versus stability; returned operations have native descriptions and tags are separated.
 * @evidence contracts/portability.md#os-neutral-implementation Native lstat/stat and URL conversion preserve lexical paths. Physical proofs preserve non-UTF-8 POSIX targets as opaque byte witnesses. Module selection keeps its native string paths.
 * @evidence contracts/performance.md#efficient-algorithms A resolution costs one Map lookup per path its search already reached and one inspection per new path; content is read only of manifests and inputs, a pass inspects each directory once and nothing below an absent one, and of the files a map declares only those of the request are inspected. A load adds one hash of the loaded text and a walk over its package scope.
 * @evidence contracts/performance.md#reuse-equivalent-work The evaluation ledger shares each path's first reading, its parsed manifest and its visited ancestors across resolutions; only `verify` and `finish` read again, because the state may have moved.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The ledger holds one entry per path met, with the content hash of each input, and drops manifest text once parsed; tokens belong to their caller, and synchronous reads leave no open file handle.
 */
function createResolutionInputRecorder(options = {}) {
  let complete = true;
  const inputs = new Map();
  /** Inputs recorded or withdrawn since the caller last took them. */
  const changed = new Set();
  /** Ancestor directories whose own symbolic links are already inputs. */
  const walked = new Set();
  /** Every path the evaluation met, as it stood then. */
  const met = new Map();
  const clock = options.now ?? (() => nanoseconds(Date.now()));
  /** Where the program registers hooks, and the number of its next one. */
  let hooks;
  /** How many steps of the loader below this recorder's hooks are open. */
  let steps = 0;
  /** The loads that are open, the innermost last. */
  const loads = [];

  /**
   * Enter a step of the loader. Outside such steps only the program registers
   * hooks.
   */
  const enterStep = () => {
    if (steps++ === 0) refuseForeignHooks();
  };
  /** Leave a step, whose hooks belong to the loader and not to the program. */
  const leaveStep = () => {
    if (--steps === 0 && hooks !== undefined) countHooks(hooks.host);
  };
  const countHooks = (host) => {
    const number = registeredHooks(host);
    if (number === undefined) complete = false;
    hooks = { host, next: number + 1 };
  };
  const refuseForeignHooks = () => {
    if (hooks === undefined) return;
    const { host, next } = hooks;
    countHooks(host);
    if (hooks.next !== next + 1) complete = false;
  };

  /**
   * The first reading of a path, taken at `at` with that of everything above it
   * and of what a link names. Another request can have met the path later than
   * this one began. Its reading then has to hold since the earlier moment.
   */
  const meet = (at, file) => {
    const known = met.get(file);
    if (known !== undefined && known.at <= at) return known;
    const directory = path.dirname(file);
    const above = directory === file ? undefined : meet(at, directory);
    const entry =
      known ??
      (above !== undefined && holdsNothing(above)
        ? { file, kind: "missing" }
        : { file, ...inspect(file) });
    entry.at = at;
    met.set(file, entry);
    if (entry.link && entry.metadata !== undefined)
      try {
        entry.target ??= linkTarget(file);
        // The stamps of a target whose name is no text stand in the metadata of
        // the link. Those of a directory with such a name do not.
        if (
          meet(at, entry.target).kind === "missing" &&
          met.get(path.dirname(entry.target)).kind === "missing"
        )
          entry.metadata = undefined;
      } catch {
        entry.metadata = undefined;
      }
    return entry;
  };

  /** The identity of a missing path's nearest existing ancestor, as its proof. */
  const absenceSignature = (file) => {
    for (let directory = path.dirname(file); ; ) {
      const above = met.get(directory);
      if (above.kind !== "missing")
        return above.metadata === undefined
          ? undefined
          : `${path.relative(directory, file)}:${above.metadata}`;
      const parent = path.dirname(directory);
      if (parent === directory) return undefined;
      directory = parent;
    }
  };

  /** Read what an entry holds, once. */
  const read = (entry) => {
    if (entry.hash !== undefined) return;
    Object.assign(
      entry,
      entry.kind === "missing"
        ? {
            hash: null,
            realpath: null,
            signature: absenceSignature(entry.file),
          }
        : contentOf(entry.file, entry),
    );
  };

  /** The package manifest an entry holds, parsed once. */
  const manifestOf = (entry) => {
    if (entry.kind !== "file") return undefined;
    read(entry);
    if (entry.text !== undefined) {
      try {
        // Node's resolver accepts a byte order mark here.
        entry.manifest = JSON.parse(entry.text.replace(/^\uFEFF/, ""));
      } catch {
        // The resolver owns malformed package diagnostics.
      }
      entry.text = undefined;
    }
    const manifest = entry.manifest;
    return manifest && typeof manifest === "object" ? manifest : undefined;
  };

  /**
   * Whether a stamp of the first reading still stands. A `final` pass also asks
   * that it was old enough to show a change.
   */
  const stands = (now, first, second, at) =>
    first === second && (!now.final || shows(first, at));

  /**
   * Whether a path kept its content, its name and its place until now: `KEPT`,
   * `MOVED`, or `UNCLEAR` when a directory above it, or the path itself, looks
   * as after a rename and as after two unrelated entries.
   */
  const kept = (now, file) => {
    let answer = now.kept.get(file);
    if (answer === undefined) {
      answer = keeps(now, met.get(file));
      now.kept.set(file, answer);
    }
    return answer;
  };
  const keeps = (now, first) => {
    const seen = inspectWithin(now, first.file);
    if (first.kind !== seen.kind) return MOVED;
    const directory = path.dirname(first.file);
    const root = directory === first.file;
    let answer = KEPT;
    if (first.kind !== "missing") {
      if (first.metadata === undefined || first.metadata !== seen.metadata)
        return MOVED;
      if (!root && !stands(now, first.changed, seen.changed, first.at)) {
        if (first.kind !== "directory" || first.link) return MOVED;
        // Its own entries move the change time of a directory too, and then the
        // directory around it tells whether the name moved.
        const above = met.get(directory);
        if (
          !stands(
            now,
            above.entries,
            inspectWithin(now, directory).entries,
            above.at,
          )
        ) {
          // An entry moves both times of a directory, and a rename only one.
          if (first.changed !== seen.changed && first.entries === seen.entries)
            return MOVED;
          answer = UNCLEAR;
        }
      }
      if (first.target !== undefined)
        answer = Math.min(answer, kept(now, first.target));
    }
    return root ? answer : Math.min(answer, kept(now, directory));
  };

  /**
   * Whether no entry came or went at a missing path since `now.since`: those of
   * the nearest existing directory above it have not moved.
   */
  const quiet = (now, file) => {
    for (let directory = path.dirname(file); ; ) {
      const seen = inspectWithin(now, directory);
      if (seen.kind === "file") return true;
      if (seen.kind !== "missing")
        return seen.kind === "directory" && shows(seen.entries, now.since);
      const parent = path.dirname(directory);
      if (parent === directory) return false;
      directory = parent;
    }
  };

  /** Leave an input without proof, whatever is read of it later. */
  const withdraw = (input) => {
    if (input.signature === undefined) return;
    input.signature = undefined;
    changed.add(input);
  };

  /** Withdraw every input that did not keep its state. */
  const withdrawMoved = (now) => {
    for (const input of inputs.values()) {
      if (input.signature === undefined) continue;
      const state = kept(now, input.file);
      if (
        state === MOVED ||
        (state === UNCLEAR &&
          (input.doubted || (now.final && input.selected && !input.loaded))) ||
        (now.final &&
          input.kind !== "missing" &&
          !agrees(input, contentOf(input.file, inspectWithin(now, input.file))))
      )
        withdraw(input);
    }
  };

  /**
   * Note a use of an input that the recorded state does not give as it was, so
   * the stamps alone can prove it, and every link that leads to it.
   */
  const doubt = (input) => {
    if (input.doubted) return;
    input.doubted = true;
    for (let current = path.dirname(input.file); ; ) {
      const above = met.get(current);
      if (above?.link) return doubt(above);
      const parent = path.dirname(current);
      if (parent === current) return;
      current = parent;
    }
  };

  /**
   * Keep one entry as an input, with every symbolic link among its lexical
   * ancestors, so retargeting one is a change. `given` tells whether the
   * recorded state gives the answer the entry took part in.
   */
  const commit = (at, entry, given) => {
    if (!given) doubt(entry);
    if (inputs.has(entry.file)) return;
    read(entry);
    inputs.set(entry.file, entry);
    changed.add(entry);
    for (let current = path.dirname(entry.file); ; ) {
      if (walked.has(current)) return;
      const above = meet(at, current);
      if (above.kind !== "missing") walked.add(current);
      // The ancestors of a link are walked where it becomes an input.
      if (above.link) return commit(at, above, true);
      const parent = path.dirname(current);
      if (parent === current) return;
      current = parent;
    }
  };

  /**
   * Record a module and every package scope manifest up to the first. When the
   * module was read from `since` on, an absent manifest that nobody had looked
   * for by then proves nothing below a directory that moved.
   */
  const recordFile = (file, at, since, given) => {
    const now = createPass({ since });
    const look = (target) => {
      const early = met.get(target)?.at <= at;
      const entry = meet(at, target);
      commit(at, entry, given);
      if (
        since !== undefined &&
        !early &&
        entry.kind === "missing" &&
        !quiet(now, target)
      )
        withdraw(entry);
      return entry;
    };
    look(file);
    searchScope({ look }, file);
  };

  /**
   * Record a file that was read from `at` on, and that has to exist. What the
   * loader selects while it loads a module is for it to read, not for Node to
   * load.
   */
  const recordSelected = (file, at, given) => {
    recordFile(file, at, at, given);
    const proof = inputs.get(file);
    const load = loads.at(-1);
    if (load === undefined) proof.selected = true;
    else load.used.push(proof);
    if (typeof proof.hash !== "string" || typeof proof.realpath !== "string")
      withdraw(proof);
  };

  /**
   * Compare the format a `.js` file was loaded in with the manifests of its
   * scope. Node decides it before the load by the `type` of the nearest one,
   * and without a `type` by the text of the file, which only the result shows.
   */
  const compareFormat = (file, at, { format, result }) => {
    const scope = [];
    const nearest = searchScope(
      {
        look(target) {
          const entry = meet(at, target);
          scope.push(entry);
          return entry;
        },
      },
      file,
    );
    const type = nearest && manifestOf(nearest)?.type;
    const declared =
      type === "module" || type === "commonjs" ? type : undefined;
    if (format === "module" || format === "commonjs") {
      // Without a `type`, CommonJS is what Node starts from.
      if (format !== (declared ?? "commonjs")) scope.forEach(withdraw);
    } else if (declared !== undefined) scope.forEach(doubt);
    else if (result?.format === "module") {
      // The syntax decided, or a manifest that was there only then.
      const now = createPass({ since: at });
      for (const entry of scope)
        if (entry.kind === "missing" && !quiet(now, entry.file))
          withdraw(entry);
    }
  };

  /**
   * Begin one search of a resolution, over what the evaluation already met.
   * `look` makes a path an input of the search, and `peek` only meets it. Node
   * reads the package scope of a file it selects, so a file is met with it.
   */
  const openSearch = (searches, at, settings) => {
    const observed = new Map();
    const peek = (file) => meet(at, file);
    const search = {
      exhaustive: false,
      extensions: options.extensions ?? hostExtensions(),
      found: false,
      observed,
      sources: false,
      targets: new Map(),
      ...settings,
      manifest: manifestOf,
      open: (own) => openSearch(searches, at, { ...own, from: search }),
      peek,
      look(file) {
        const entry = peek(file);
        if (!observed.has(file)) {
          observed.set(file, entry);
          if (entry.kind === "file")
            searchScope({ look: peek }, selectedFile(file));
        }
        return entry;
      },
    };
    searches.push(search);
    return search;
  };

  /** The extensions of an exhaustive search: the probed ones, then the rest. */
  const everyExtension = () => [
    ...new Set([
      ...(options.extensions ?? hostExtensions()),
      ...SERVED_EXTENSIONS,
    ]),
  ];

  /**
   * Record a request whose answer its searches do not explain. The spellings
   * they left out are inputs too, and what is absent now has to have been
   * absent since the request began.
   */
  const recordUnexplained = ({ at, parentFile, searches, specifier }, file) => {
    const every = [...searches];
    const search = openSearch(every, at, {
      exhaustive: true,
      extensions: everyExtension(),
    });
    if (isLocal(specifier)) searchLocal(search, specifier, parentFile);
    else if (file !== undefined && !specifier.startsWith("#"))
      searchPackage(search, specifier, parentFile, file);
    const now = createPass({ since: at });
    for (const { observed } of every)
      for (const entry of observed.values()) {
        commit(at, entry, false);
        if (entry.kind === "missing" && !quiet(now, entry.file))
          withdraw(entry);
      }
  };

  return {
    /**
     * Observe what one resolution will read, before it runs.
     *
     * @param {string} specifier
     * @param {string | undefined} parent The importer, a path or a file URL.
     *   Without one, only an absolute specifier can be looked up.
     * @param {Iterable<string>} [conditions] The conditions the resolver takes
     *   targets of a package map by. Without them, no answer of a map stands
     *   where the stamps decide nothing.
     */
    beginResolution(specifier, parent, conditions) {
      enterStep();
      const at = clock();
      const parentFile = asFile(parent) ?? asFile(specifier);
      const searches = [];
      const token = {
        at,
        conditions,
        parentFile,
        searches,
        specifier,
      };
      // A builtin or a `data:` URL is on no disk, and a name without an importer
      // is looked up from no known place.
      if (
        typeof specifier !== "string" ||
        parentFile === undefined ||
        Module.isBuiltin(specifier) ||
        (!isLocal(specifier) && /^[a-z][a-z0-9+.-]*:/i.test(specifier))
      )
        return token;
      if (isLocal(specifier)) {
        const search = openSearch(searches, at, {
          sources: /\.[cm]?tsx?$/i.test(parentFile),
        });
        if (!searchLocal(search, specifier, parentFile)) {
          // The ttsx hooks serve more spellings once Node rejects them all.
          search.exhaustive = true;
          search.extensions = everyExtension();
          searchLocal(search, specifier, parentFile);
        }
      } else if (specifier.startsWith("#")) {
        // Each declared target is a search of its own. The one that reached the
        // selected file is kept, and a failed resolution keeps them all. A bare
        // target is looked up from the manifest that declares it.
        const owner = openSearch(searches, at);
        const scope = searchScope(owner, parentFile);
        const targets = mappedTargets(
          scope && manifestOf(scope)?.imports,
          specifier,
        );
        owner.declared = targets.size;
        owner.map = {
          request: specifier,
          value: scope && manifestOf(scope)?.imports,
        };
        owner.builtins = new Set();
        for (const target of targets) {
          if (target.startsWith("#")) continue;
          if (Module.isBuiltin(target)) {
            owner.builtins.add(builtinName(target));
            owner.targets.set(target, builtinName(target));
            continue;
          }
          const search = owner.open({ sources: true });
          owner.targets.set(target, search);
          if (target.startsWith("./") || target.startsWith("../")) {
            const base = path.resolve(path.dirname(scope.file), target);
            searchBase(search, base);
            // Node probes nothing for a target.
            if (search.outcome?.file !== base) search.outcome = undefined;
          } else searchPackage(search, target, scope.file);
        }
      } else searchPackage(openSearch(searches, at), specifier, parentFile);
      return token;
    },
    /**
     * Settle a resolution: keep the observations of the searches that reached
     * the selected file, each with the searches that led to it, and require
     * positive proof for that file. A resolution that reached none keeps them
     * all.
     *
     * @param {object} token What `beginResolution` returned.
     * @param {string | undefined} resolved The selected module, a path or a
     *   file URL, or `undefined` when the resolution failed.
     * @param {unknown} [error] What a failed resolution threw. Its `code` tells
     *   whether the searches explain the failure.
     * @param {Iterable<string>} [conditions] The conditions of a resolver that
     *   selects them by the package it finds, and so tells them only here.
     */
    endResolution(token, resolved, error, conditions = token.conditions) {
      leaveStep();
      const { at, searches } = token;
      const file = asFile(resolved);
      const selected = selectedFile(resolved, realpathWitness);
      const reached =
        selected === undefined
          ? []
          : searches.filter((search) => reaches(search, selected));
      const settled = new Set();
      for (const end of reached.length === 0 ? searches : reached)
        for (let search = end; search !== undefined; search = search.from)
          settled.add(search);
      const explained =
        reached.length !== 0 ||
        (typeof resolved === "string"
          ? file === undefined &&
            searches.some(({ builtins }) =>
              builtins?.has(builtinName(resolved)),
            )
          : explainsFailure(searches, error));
      // Which target a map refuses depends on its conditions, so a failure
      // under a map is explained and still not the only answer.
      const given =
        explained &&
        searches.length !== 0 &&
        (typeof resolved === "string"
          ? gives(searches[0], conditions && new Set(conditions), (answer) =>
              file === undefined
                ? answer === builtinName(resolved)
                : selectedFile(answer, realpathWitness) === selected,
            )
          : searches.every(({ map }) => map === undefined));
      for (const search of settled)
        for (const entry of search.observed.values()) commit(at, entry, given);
      if (!explained && searches.length !== 0) recordUnexplained(token, file);
      if (file !== undefined) recordSelected(file, at, given);
    },
    /**
     * Observe a module that is about to be loaded.
     *
     * @param {string} url What the loader was asked for, a path or a file URL.
     */
    beginLoad(url) {
      enterStep();
      const load = { at: clock(), file: asFile(url), used: [] };
      loads.push(load);
      return load;
    },
    /**
     * Settle a load with what it gave, and compare that with the record. A
     * module that no recorded resolution selected becomes an input here.
     *
     * @param {object} token What `beginLoad` returned.
     * @param {object} [loaded] What was loaded, or nothing when the load
     *   failed.
     * @param {string | null} [loaded.format] The format the resolver had given
     *   the load.
     * @param {{ format?: string | null; source?: unknown }} [loaded.result]
     *   What the loader below returned.
     * @param {boolean} [loaded.compiled] Whether the module runs from a text
     *   compiled from the file, which the caller compiles again itself from
     *   what stands at the end. That proves what the compiler read as well.
     */
    endLoad(load, loaded = {}) {
      const { at, file, used } = load;
      loads.splice(loads.lastIndexOf(load), 1);
      leaveStep();
      if (!loaded.compiled) for (const input of used) input.selected = true;
      if (file === undefined) return;
      if (!inputs.has(file)) recordSelected(file, at, false);
      const input = inputs.get(file);
      input.loaded = true;
      const source = loaded.result?.source;
      if (
        !loaded.compiled &&
        !(
          (typeof source === "string" || ArrayBuffer.isView(source)) &&
          crypto.createHash("sha256").update(source).digest("hex") ===
            input.hash
        )
      )
        doubt(input);
      if (path.extname(file) === ".js") compareFormat(file, at, loaded);
    },
    /**
     * Mark where the evaluation's own code begins. A hook it registers from now
     * on can answer a resolution and a load before the caller's hooks are
     * asked, even one it removes again, so the record is then incomplete. Hooks
     * that the loader registers while a resolution or a load is open do not
     * count.
     *
     * @param {Pick<typeof Module, "registerHooks">} [host] Where hooks are
     *   registered, this runtime by default.
     */
    watchHooks(host = Module) {
      countHooks(host);
    },
    /**
     * Record a module the evaluation loaded outside a resolution, with its
     * package scope.
     *
     * @param {string} resolved A path or a file URL.
     * @param {number} [since] When the module can have been read first, in
     *   milliseconds of the system clock. Omitted, it is read after this call.
     */
    recordFile(resolved, since) {
      const file = asFile(resolved);
      if (file === undefined) return;
      const read = since === undefined ? undefined : nanoseconds(since);
      // A load that follows is observed. One that is over was not.
      recordFile(file, read ?? clock(), read, read === undefined);
      inputs.get(file).selected = true;
    },

    /** Withdraw completeness when the evaluator cannot observe an input source. */
    invalidateObservation() {
      complete = false;
    },

    /**
     * Withdraw the inputs that moved since they were first read, for a caller
     * that takes them and reads their content again itself.
     */
    verify() {
      withdrawMoved(createPass());
    },

    /**
     * Revalidate known inputs; completeness describes separately whether every
     * resolution and load reached the caller's hooks.
     */
    finish() {
      refuseForeignHooks();
      withdrawMoved(createPass({ final: true }));
      const proven = [...inputs.values()].filter(
        ({ signature }) => signature !== undefined,
      );
      return {
        complete,
        hashes: Object.fromEntries(
          proven.map(({ file, hash }) => [file, hash]),
        ),
        inputs: [...inputs.keys()].sort(),
        realpaths: Object.fromEntries(
          proven.map(({ file, realpath }) => [file, realpath]),
        ),
      };
    },

    /**
     * Take the inputs recorded or withdrawn since the last call, each as it was
     * first read, for a caller that verifies them itself or must not lose them
     * when the process ends early. `signature` is the metadata the reading was
     * taken under, which a later observer compares with its own. An input
     * without proof is marked `unstable`, and stays so.
     */
    takeInputs() {
      const taken = [...changed];
      changed.clear();
      return taken.map(({ file, hash, realpath, signature }) =>
        signature === undefined
          ? { resolved: file, unstable: true }
          : { resolved: file, hash, realpath, signature },
      );
    },
  };
}

/**
 * Install supported resolution observation for one isolated evaluation.
 *
 * Hooks registered through `module.registerHooks`, the supported customization
 * API, observe the resolutions and loads that reach them. A runtime that does
 * not expose hooks, or whose `require.resolve` bypasses them, leaves the
 * observation incomplete, and so does a hook registered after these. Evaluation
 * still proceeds; its consumer must withdraw reuse rather than assume an
 * unobserved resolution consulted no inputs. No private resolver entry point is
 * replaced. The permanent hook handle is not returned or deregistered here; the
 * caller owns the isolated process lifetime, and repeated installation retains
 * additional callbacks and their recorders.
 *
 * @param {ReturnType<typeof createResolutionInputRecorder>} recorder
 * @param {Pick<typeof Module, "registerHooks">} [host] Where the hook is
 *   registered, this runtime by default.
 * @evidence contracts/common.md#principled-implementation Public synchronous hooks bracket actual resolution and loading; an unsuccessful capability probe or registration withdraws completeness while preserving ordinary evaluation.
 * @evidence contracts/common.md#clear-and-simple-design This adapter installs one callback for each step and leaves storage and capability state with the supplied recorder.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only documented module.registerHooks is used; unsupported require.resolve observation is explicit and no foreign resolver or internal method is replaced.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains isolated ownership, unsupported-runtime effects and incomplete reuse; tags follow a blank comment line.
 * @evidence contracts/portability.md#os-neutral-implementation Runtime capability is probed directly, independent of OS or guessed Node version; resolved file URLs are interpreted by the recorder's native boundary.
 * @evidence contracts/performance.md#efficient-algorithms A callback delegates once to Node's resolver or loader, and the recorder reads each path a search newly reaches once before it; the capability probe performs one separate native resolution.
 * @evidence contracts/performance.md#reuse-equivalent-work All callbacks share the supplied evaluation ledger; probe observations are a capability question, not cached module-resolution answers.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The temporary probe attempts deregistration in finally; successfully installed observation hooks retain the recorder without a returned cleanup handle. Repeated installations are not deduplicated or bounded here, so the caller owns process isolation and eventual hook/ledger lifetime.
 */
function observeResolutions(recorder, host = Module) {
  if (!requireResolveConsultsHooks(host)) recorder.invalidateObservation();
  if (typeof host.registerHooks !== "function") return;
  try {
    host.registerHooks({
      resolve(specifier, context, nextResolve) {
        const resolution = recorder.beginResolution(
          specifier,
          context.parentURL,
          context.conditions,
        );
        let resolved;
        try {
          resolved = nextResolve(specifier, context);
        } catch (error) {
          recorder.endResolution(resolution, undefined, error);
          throw error;
        }
        recorder.endResolution(
          resolution,
          typeof resolved === "string" ? resolved : resolved && resolved.url,
        );
        return resolved;
      },
      load(url, context, nextLoad) {
        const load = recorder.beginLoad(url);
        let result;
        try {
          return (result = nextLoad(url, context));
        } finally {
          recorder.endLoad(load, { format: context.format, result });
        }
      },
    });
    recorder.watchHooks(host);
  } catch {
    recorder.invalidateObservation();
  }
}

/**
 * Whether `require.resolve` consults resolve hooks registered with
 * `module.registerHooks`, asked of the runtime rather than read from its
 * version: a sentinel only a probe hook answers is resolved, and the hook is
 * removed after. Absence or refusal of the public API means incomplete
 * observation, not a configuration evaluation error. The returned flag records
 * that the hook was consulted, not independent successful resolution; cleanup
 * remains the registered hook's supported deregistration operation.
 *
 * @param {Pick<typeof Module, "registerHooks">} [host] Where the probe hook is
 *   registered, this runtime by default.
 * @returns {boolean} Whether the runtime asked the hook.
 * @evidence contracts/common.md#principled-implementation A sentinel short-circuited exclusively by a temporary public hook tests whether createRequire.resolve actually invokes that hook on this runtime.
 * @evidence contracts/common.md#clear-and-simple-design A boolean capability result separates installation policy from the probe's registration and cleanup.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No Node version list or private resolver replacement substitutes for observing the supported hook; inability to register returns false.
 * @evidence contracts/common.md#meaningful-documentation Native documentation identifies the probed API, temporary lifetime and conservative failure meaning with separated acknowledgment tags.
 * @evidence contracts/portability.md#os-neutral-implementation The sentinel uses createRequire anchored by a native absolute path and executable file URL; actual runtime behavior supplies capability across platforms.
 * @evidence contracts/performance.md#efficient-algorithms One registration and sentinel resolution delegate to Node's current hook/require resolver, with cwd/path/file-URL text work and runtime-owned hook state. No fixture is created; fixed wrapper calls do not bound delegated resolution work or earlier hook costs.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each query observes current hook behavior and retains no answer or equivalent-request coordinator; the caller owns its installation decision.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Finally invokes deregistration on the locally acquired hook after success or refusal; it creates no temporary file and retains no own registry. Supported cleanup errors are not caught or converted into false, and Node owns delegated hook state.
 */
function requireResolveConsultsHooks(host = Module) {
  if (typeof host.registerHooks !== "function") return false;
  const sentinel = `./.ttsc-require-resolve-probe-${process.pid}`;
  let consulted = false;
  let probe;
  try {
    probe = host.registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier !== sentinel) return nextResolve(specifier, context);
        consulted = true;
        return {
          shortCircuit: true,
          url: pathToFileURL(process.execPath).href,
        };
      },
    });
    Module.createRequire(path.join(process.cwd(), "noop.js")).resolve(sentinel);
  } catch {
    // A runtime that never consulted the hook refuses the sentinel.
  } finally {
    probe?.deregister();
  }
  return consulted;
}

module.exports = {
  createResolutionInputRecorder,
  observeResolutions,
  requireResolveConsultsHooks,
  moduleResolutionBaseSelects,
};
