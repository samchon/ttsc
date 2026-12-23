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
 * The observations made before the resolver ran are the ones kept, so a
 * candidate that appears while the program evaluates cannot bless the earlier
 * result. When the resolver selected a file this order does not contain, a
 * resolver of the program's own chose it. Every spelling is an input then, read
 * after the fact, and one below a directory that moved meanwhile proves nothing.
 *
 * A missing path is proven absent by both readings and by its nearest existing
 * ancestor staying the same directory. What else that directory holds is no
 * input: a search passes through directories other programs write to, such as
 * the parent of the project or the user's home, and an unrelated entry there
 * must not withdraw the proof. An answer that contradicts the first readings
 * was made from another state, whether or not that state is still there: the
 * resolver failed although a search ended at a file, or chose a file no search
 * contains. What was read below a directory whose entries moved since then
 * proves nothing.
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

/** The registry CommonJS probes in key order, read while a program can extend it. */
const NATIVE_EXTENSIONS = Module.createRequire(process.execPath).extensions;

/** The order Bun's resolver probes, which its extension registry does not state. */
const BUN_EXTENSIONS = [
  ".tsx",
  ".jsx",
  ".ts",
  ".mjs",
  ".js",
  ".cjs",
  ".json",
];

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

/** Encode physical identity for the proof envelope, using the RuntimeFilesystem.realpathWitness protocol. The Go-embedded recorder has no runtime dependency on the ttsc launcher. */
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
 *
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
 * its target appears. `stamps` move with the entries of a directory.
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
    stamps: `${target.mtimeNs}:${target.ctimeNs}`,
  };
}

/**
 * One pass over the filesystem, which takes the state it meets as one moment.
 * It inspects and reads each path once, and the next pass starts afresh.
 */
function createPass() {
  return { inspected: new Map(), observed: new Map() };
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
      parent !== undefined &&
      (parent.kind === "missing" || (parent.kind === "file" && !parent.link))
        ? { kind: "missing" }
        : inspect(file);
    pass.inspected.set(file, seen);
  }
  return seen;
}

/** The identity of a missing path's nearest existing ancestor, as its proof. */
function absenceSignature(pass, file) {
  for (let directory = path.dirname(file); ; ) {
    const seen = inspectWithin(pass, directory);
    if (seen.kind !== "missing")
      return seen.metadata === undefined
        ? undefined
        : `${path.relative(directory, file)}:${seen.metadata}`;
    const parent = path.dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

/**
 * Observe one path in one pass: its content hash and physical path, both `null`
 * when it is absent, between two readings of its metadata. `signature` is
 * `undefined` when the readings differ or could not be taken, and the
 * observation then proves nothing. A package manifest keeps its text for the
 * search that reads it.
 */
function observe(pass, file) {
  let observation = pass.observed.get(file);
  if (observation === undefined) {
    observation = readObservation(pass, file);
    pass.observed.set(file, observation);
  }
  return observation;
}

function readObservation(pass, file) {
  const before = inspectWithin(pass, file);
  if (before.kind === "missing")
    return {
      file,
      hash: null,
      kind: before.kind,
      realpath: null,
      signature: absenceSignature(pass, file),
    };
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
    file,
    hash,
    kind: before.kind,
    realpath,
    signature:
      before.metadata !== undefined &&
      before.metadata === inspect(file).metadata
        ? `:${before.metadata}`
        : undefined,
    text,
  };
}

/** The package manifest an observation read, parsed once. */
function manifestOf(observation) {
  if (observation.text !== undefined) {
    try {
      // Node's resolver accepts a byte order mark here.
      observation.manifest = JSON.parse(
        observation.text.replace(/^\uFEFF/, ""),
      );
    } catch {
      // The resolver owns malformed package diagnostics.
    }
    observation.text = undefined;
  }
  const manifest = observation.manifest;
  return manifest && typeof manifest === "object" ? manifest : undefined;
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

/**
 * Accept a path as the end of a search. An `exhaustive` search ends at none.
 * Beside a JavaScript file, a search whose importer is compiled from TypeScript
 * also observes the sources the importer can be served instead.
 */
function accepts(search, observation) {
  if (search.exhaustive || observation.kind !== "file") return false;
  if (search.sources)
    for (const source of typescriptSources(observation.file))
      search.look(source);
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
  const manifest = manifestOf(search.look(path.join(base, "package.json")));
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
 * spelling or root. An exhaustive search ends at the root that holds the
 * selected file.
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
    search.exported = {
      directory,
      targets: exportTargets(manifest.exports, [".", ...subpath].join("/")),
    };
    if (search.exhaustive) searchExported(search);
    return !search.exhaustive;
  };
  const scope = searchScope({ look: search.peek }, parentFile);
  const own = scope === undefined ? undefined : manifestOf(scope);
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
        manifestOf(search.look(path.join(directory, "package.json"))),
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

/** Look at every file the `exports` that ended a search can answer with. */
function searchExported(search) {
  for (const target of search.exported.targets)
    if (target.startsWith("./"))
      search.look(path.resolve(search.exported.directory, target));
}

/** Whether a search reached the file a resolution selected. */
function reaches(search, selected) {
  for (const observation of search.observed.values())
    if (observation.realpath === selected) return true;
  if (search.exported === undefined) return false;
  const { directory, targets } = search.exported;
  try {
    const relative = physicallyRelative(
      fs.realpathSync.native(directory),
      selected,
    );
    return (
      relative !== undefined &&
      targets.has("./" + relative.split(path.sep).join("/"))
    );
  } catch {
    return false;
  }
}

/** Whether two observations of one path agree and both prove their state. */
function agrees(left, right) {
  return (
    left.signature !== undefined &&
    left.signature === right.signature &&
    left.realpath === right.realpath &&
    left.hash === right.hash
  );
}

/**
 * Record the inputs of one evaluation.
 *
 * The caller installs its own resolution hooks and brackets every resolution
 * with `beginResolution` and `endResolution`; `recordFile` records a module the
 * evaluation loaded outside a resolution, such as its entry; `finish` re-reads
 * every input once the evaluation ended and returns the record.
 *
 * Each path is read twice in an evaluation however many resolutions name it:
 * when a search first reaches it, and in `finish`. The first reading stays
 * authoritative, and a second one that differs in content, physical path or
 * metadata withdraws the proof instead of refreshing it.
 *
 * The caller must observe every resolution through supported hooks, and call
 * `invalidateObservation` when its observation capability is incomplete.
 * Completeness is separate from per-input stability: a moved input remains in
 * the input set without a hash, even when resolution observation is complete.
 *
 * @param {{ extensions?: readonly string[] }} [options] The extensions the
 *   host's resolution probes, in order. Omitted, they are the ones the running
 *   JavaScript runtime probes when the resolution begins.
 *
 * @evidence contracts/common.md#principled-implementation Searches follow the resolver's documented order from importer scope, search roots and manifests, and end where the resolver ends; a selection outside that order widens the inputs instead of trusting the model, and an absent selected file proves nothing.
 * @evidence contracts/common.md#clear-and-simple-design One ledger of observations by path backs every resolution; a search only decides which paths to read, and settling only decides which of them to keep.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown observations retain missing proofs and incomplete capability remains false; no expected digest or resolver monkeypatch makes reuse appear valid.
 * @evidence contracts/common.md#meaningful-documentation JSDoc describes hook ownership, entry recording, the two readings, selected-file proof and capability versus stability; returned operations have native descriptions and tags are separated.
 * @evidence contracts/portability.md#os-neutral-implementation Native lstat/stat and URL conversion preserve lexical paths. Physical proofs preserve non-UTF-8 POSIX targets as opaque byte witnesses. Module selection keeps its native string paths.
 * @evidence contracts/performance.md#efficient-algorithms A resolution costs one Map lookup per path its search already reached and one reading per new path; a pass inspects each directory once and nothing below an absent one, and declared export targets are compared as text without touching the filesystem.
 * @evidence contracts/performance.md#reuse-equivalent-work The evaluation ledger shares each path's first reading, its parsed manifest and its visited ancestors across resolutions; only `finish` reads again, because the state may have moved.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The ledger holds one observation per distinct input and one inspection per path met, and drops manifest text once parsed; tokens belong to their caller, and synchronous reads leave no open file handle.
 */
function createResolutionInputRecorder(options = {}) {
  let complete = true;
  const inputs = new Map();
  /** Inputs recorded or withdrawn since the caller last took them. */
  const changed = new Set();
  /** Ancestor directories whose own symbolic links are already inputs. */
  const walked = new Set();
  /** How each inspected path stood when the evaluation first met it. */
  const stood = new Map();

  /** Keep what a pass was the first to inspect. */
  const remember = (pass) => {
    for (const [file, seen] of pass.inspected)
      if (!stood.has(file)) stood.set(file, seen);
  };

  /**
   * Whether the nearest directory above `file` that the evaluation knew has
   * other entries or is another one now. Below a directory that is missing
   * both times, the one above it tells whether it was there in between.
   */
  const moved = (now, file) => {
    for (let directory = path.dirname(file); ; ) {
      const first = stood.get(directory);
      if (first !== undefined) {
        const seen = inspectWithin(now, directory);
        if (
          first.kind !== seen.kind ||
          first.metadata !== seen.metadata ||
          first.stamps !== seen.stamps
        )
          return true;
        if (first.kind !== "missing") return false;
      }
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

  /**
   * Keep one observation as an input, with every symbolic link among its
   * lexical ancestors, so retargeting one is a change.
   */
  const commit = (pass, observation) => {
    const first = inputs.get(observation.file);
    if (first !== undefined) {
      if (first !== observation && !agrees(first, observation)) withdraw(first);
      return;
    }
    inputs.set(observation.file, observation);
    changed.add(observation);
    for (let current = path.dirname(observation.file); ; ) {
      if (walked.has(current)) return;
      const seen = inspectWithin(pass, current);
      if (seen.kind !== "missing") walked.add(current);
      if (seen.link) {
        // Its own ancestors are walked where it becomes an input.
        if (!inputs.has(current)) commit(pass, observe(pass, current));
        return;
      }
      const parent = path.dirname(current);
      if (parent === current) return;
      current = parent;
    }
  };

  /** Record a module and every package scope manifest up to the first. */
  const recordFile = (resolved, pass = createPass()) => {
    const file = asFile(resolved);
    if (file === undefined) return;
    const look = (target) => {
      if (!inputs.has(target)) commit(pass, observe(pass, target));
      return inputs.get(target);
    };
    look(file);
    searchScope({ look }, file);
    remember(pass);
  };

  /**
   * Begin one search of a resolution, over what the evaluation already read.
   * `look` makes a path an input of the search, and `peek` only reads it.
   */
  const openSearch = (pass, settings) => {
    const observed = new Map();
    const peek = (file) => inputs.get(file) ?? observe(pass, file);
    return {
      exhaustive: false,
      extensions: options.extensions ?? hostExtensions(),
      observed,
      sources: false,
      ...settings,
      peek,
      look(file) {
        let observation = observed.get(file);
        if (observation === undefined) {
          observation = peek(file);
          observed.set(file, observation);
        }
        return observation;
      },
    };
  };

  /** The extensions of an exhaustive search: the probed ones, then the rest. */
  const everyExtension = () => [
    ...new Set([
      ...(options.extensions ?? hostExtensions()),
      ...SERVED_EXTENSIONS,
    ]),
  ];

  /**
   * Record what a settled resolution turned out to depend on beyond its
   * searches. These paths are read only now, so nothing but the stamps of their
   * directory tells what they were when the resolver ran, and one below a
   * directory whose entries moved proves nothing.
   */
  const recordLater = (explore) => {
    const later = createPass();
    const search = openSearch(later, {
      exhaustive: true,
      extensions: everyExtension(),
    });
    explore(search);
    for (const observation of search.observed.values()) {
      if (!inputs.has(observation.file) && moved(later, observation.file))
        observation.signature = undefined;
      commit(later, observation);
    }
    remember(later);
  };

  /**
   * Withdraw what the searches of a contradicted resolution read below a
   * directory that moved since. A search that ended at `exports` contradicts no
   * failure, because the map itself can refuse the request.
   */
  const withdrawMoved = (searches) => {
    const now = createPass();
    for (const search of searches)
      for (const { file } of search.observed.values())
        if (moved(now, file)) withdraw(inputs.get(file));
  };

  return {
    /**
     * Observe what one resolution will read, before it runs.
     *
     * @param {string} specifier
     * @param {string | undefined} parent The importer, a path or a file URL.
     *   Without one, only an absolute specifier can be looked up.
     */
    beginResolution(specifier, parent) {
      const pass = createPass();
      const parentFile = asFile(parent) ?? asFile(specifier);
      const searches = [];
      const token = { parentFile, pass, searches, specifier };
      // A builtin or a `data:` URL is on no disk, and a name without an importer
      // is looked up from no known place.
      if (
        typeof specifier !== "string" ||
        parentFile === undefined ||
        Module.isBuiltin(specifier) ||
        (!isLocal(specifier) && /^[a-z][a-z0-9+.-]*:/i.test(specifier))
      )
        return token;
      const open = (settings) => {
        const search = openSearch(pass, settings);
        searches.push(search);
        return search;
      };
      if (isLocal(specifier)) {
        const search = open({ sources: /\.[cm]?tsx?$/i.test(parentFile) });
        search.ended = searchLocal(search, specifier, parentFile);
        if (!search.ended) {
          // The ttsx hooks serve more spellings once Node rejects them all.
          search.exhaustive = true;
          search.extensions = everyExtension();
          searchLocal(search, specifier, parentFile);
        }
      } else if (specifier.startsWith("#")) {
        // Each declared target is a search of its own. The one that reached the
        // selected file is kept, and a failed resolution keeps them all. A bare
        // target is looked up from the manifest that declares it.
        const owner = open({ always: true });
        const scope = searchScope(owner, parentFile);
        const imports = scope && manifestOf(scope)?.imports;
        for (const target of mappedTargets(imports, specifier)) {
          const search = open({ sources: true });
          if (target.startsWith("./") || target.startsWith("../"))
            search.ended = searchBase(
              search,
              path.resolve(path.dirname(scope.file), target),
            );
          else if (!target.startsWith("#") && !Module.isBuiltin(target))
            search.ended = searchPackage(search, target, scope.file);
        }
      } else {
        const search = open();
        search.ended = searchPackage(search, specifier, parentFile);
      }
      return token;
    },
    /**
     * Settle a resolution: keep the observations of the searches that reached
     * the selected file, and require positive proof for that file.
     *
     * @param {object} token What `beginResolution` returned.
     * @param {string | undefined} resolved The selected module, a path or a
     *   file URL, or `undefined` when the resolution failed.
     */
    endResolution(token, resolved) {
      const { parentFile, pass, searches, specifier } = token;
      remember(pass);
      const file = asFile(resolved);
      const selected = selectedFile(resolved, realpathWitness);
      const reached =
        selected === undefined
          ? []
          : searches.filter((search) => reaches(search, selected));
      for (const search of searches)
        if (reached.length === 0 || search.always || reached.includes(search))
          for (const observation of search.observed.values())
            commit(pass, observation);
      if (file === undefined) {
        // A map that ended a search named no usable file. Any file it declares
        // can appear and answer.
        for (const { exported } of searches)
          if (exported !== undefined)
            recordLater((search) => searchExported({ ...search, exported }));
        // The resolver refused the file a search ended at, so that end hides
        // spellings the resolver went on to.
        const refused = searches.filter(
          (search) => search.ended && search.exported === undefined,
        );
        withdrawMoved(refused);
        if (refused.length !== 0 && isLocal(specifier))
          recordLater((search) => searchLocal(search, specifier, parentFile));
        remember(pass);
        return;
      }
      if (reached.length === 0 && searches.length !== 0) {
        // A resolver of the program's own chose a file in no search. Which
        // spellings it read is unknown, so every one is an input.
        withdrawMoved(searches);
        if (isLocal(specifier))
          recordLater((search) => searchLocal(search, specifier, parentFile));
        else if (!specifier.startsWith("#"))
          recordLater((search) =>
            searchPackage(search, specifier, parentFile, file),
          );
      }
      recordFile(file, pass);
      const proof = inputs.get(file);
      if (typeof proof.hash !== "string" || typeof proof.realpath !== "string")
        withdraw(proof);
    },
    recordFile(resolved) {
      recordFile(resolved);
    },

    /** Withdraw completeness when the evaluator cannot observe an input source. */
    invalidateObservation() {
      complete = false;
    },

    /**
     * Revalidate known inputs; completeness describes resolution capability
     * separately.
     */
    finish() {
      const pass = createPass();
      const proven = [];
      for (const first of inputs.values()) {
        if (first.signature === undefined) continue;
        if (agrees(first, observe(pass, first.file))) proven.push(first);
        else withdraw(first);
      }
      return {
        complete,
        hashes: Object.fromEntries(proven.map(({ file, hash }) => [file, hash])),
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
 * A resolve hook registered through `module.registerHooks`, the supported
 * customization API, observes resolutions that reach the installed hook. A
 * runtime that does not expose hooks, or whose `require.resolve` bypasses them,
 * leaves the observation incomplete. Evaluation still proceeds; its consumer
 * must withdraw reuse rather than assume an unobserved resolution consulted no
 * inputs. No private resolver entry point is replaced.
 * The permanent hook handle is not returned or deregistered here; the caller
 * owns the isolated process lifetime, and repeated installation retains
 * additional callbacks and their recorders.
 *
 * @param {ReturnType<typeof createResolutionInputRecorder>} recorder
 * @param {Pick<typeof Module, "registerHooks">} [host] Where the hook is
 *   registered, this runtime by default.
 *
 * @evidence contracts/common.md#principled-implementation Public synchronous resolve hooks bracket actual resolution; an unsuccessful capability probe or registration withdraws completeness while preserving ordinary evaluation.
 * @evidence contracts/common.md#clear-and-simple-design This adapter installs one resolution callback and leaves storage and capability state with the supplied recorder.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only documented module.registerHooks is used; unsupported require.resolve observation is explicit and no foreign resolver or internal method is replaced.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains isolated ownership, unsupported-runtime effects and incomplete reuse; tags follow a blank comment line.
 * @evidence contracts/portability.md#os-neutral-implementation Runtime capability is probed directly, independent of OS or guessed Node version; resolved file URLs are interpreted by the recorder's native boundary.
 * @evidence contracts/performance.md#efficient-algorithms A callback delegates once to Node's resolver, and the recorder reads each path a search newly reaches once before it; the capability probe performs one separate native resolution.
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
        );
        let resolved;
        try {
          resolved = nextResolve(specifier, context);
        } catch (error) {
          recorder.endResolution(resolution, undefined);
          throw error;
        }
        recorder.endResolution(
          resolution,
          typeof resolved === "string" ? resolved : resolved && resolved.url,
        );
        return resolved;
      },
    });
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
 *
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
