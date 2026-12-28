"use strict";

// Evaluates one lint config and records everything that can change the answer.
//
// The native host and the descriptor factory each run this file in a process of
// its own, plain Node for a JavaScript config and ttsx for a typed one. Both
// embed its text in their loader (config_loader.cjs, config_loader.mts and
// src/createTtscPlugin.ts), so it uses nothing but Node's own modules. A unit
// test requires it and calls evaluateLintConfig directly.

const { Buffer } = require("node:buffer");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const { createRequire, isBuiltin, registerHooks } = require("node:module");
const path = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");

const MISSING_DIGEST = createHash("sha256").update("missing\0").digest("hex");

// The ITtscLintConfig keys that survive the JSON round trip to the host.
const CONFIG_KEYS = new Set([
  "files",
  "ignores",
  "extends",
  "plugins",
  "rules",
  "format",
]);
// What Node appends to a CommonJS request, the request itself first.
const NODE_MODULE_EXTENSIONS = ["", ".js", ".json", ".node"];
// What ttsx and the TypeScript checker add to them outside node_modules.
const SOURCE_MODULE_EXTENSIONS = [
  ...NODE_MODULE_EXTENSIONS,
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".d.ts",
  ".d.mts",
  ".d.cts",
  ".jsx",
  ".mjs",
  ".cjs",
];

module.exports = {
  createDependencyGraph,
  evaluateLintConfig,
  runLintConfigLoader,
};

// runLintConfigLoader is the whole program of a loader process. The result
// travels through a private file, because user code may write to stdout.
async function runLintConfigLoader(
  configUrl,
  resolutionRoot,
  configChain,
  outputPath,
) {
  try {
    const { dependencies, entries, value } = await evaluateLintConfig(
      configUrl,
      resolutionRoot,
      configChain,
    );
    let result;
    try {
      result = JSON.stringify({ dependencies, entries, value });
    } catch (error) {
      // Contributors are read from live objects, so a caller that asked for
      // them does not depend on what JSON can hold.
      if (entries === undefined) throw error;
      result = JSON.stringify({ dependencies, entries });
    }
    fs.writeFileSync(outputPath, result, "utf8");
  } catch (error) {
    reportLoaderFailure(error, outputPath);
  }
}

// evaluateLintConfig imports a config and resolves what it exports. The chain
// names the config files whose extends led here, or is null when the caller
// reads the config alone and resolves neither its contributors nor its bases.
// The caller reports a config that is no object, so it gets no value.
async function evaluateLintConfig(configUrl, resolutionRoot, configChain) {
  const graph = createDependencyGraph(configUrl, path.resolve(resolutionRoot));
  const hooks = registerHooks({ resolve: graph.resolve });
  try {
    const location = fileURLToPath(configUrl);
    const config = await resolveConfig(
      await importConfig(location, configUrl),
      true,
    );
    const entries =
      configChain === null
        ? undefined
        : await collectPluginEntries(config, location, configChain, graph);
    const value =
      isObject(config) && !Array.isArray(config)
        ? toSerializableConfig(config)
        : undefined;
    return { dependencies: graph.finalizeDependencies(), entries, value };
  } finally {
    hooks.deregister();
  }
}

async function importConfig(location, url) {
  return location.toLowerCase().endsWith(".json")
    ? JSON.parse(fs.readFileSync(location, "utf8").replace(/^\uFEFF/, ""))
    : await import(url);
}

// reportLoaderFailure ends the loader process on both channels its parent uses.
//
// The stack is for a reader and streams to stderr as it is written. The reason
// is a fact about the user's config that a caller has to act on, so it travels
// as data through the result file the parent already reads. Only a well-formed
// envelope is honoured there, so a partially written or unrelated file leaves
// the process status to speak for itself.
function reportLoaderFailure(error, outputPath) {
  // The trailing newline ends the stack as a line of its own. Without it the
  // parent's own message, written to this same stream, starts mid-line.
  process.stderr.write(
    (error && error.stack ? error.stack : String(error)) + "\n",
  );
  try {
    fs.writeFileSync(
      outputPath,
      JSON.stringify({
        __ttscLoaderError:
          error && error.message ? String(error.message) : String(error),
      }),
      "utf8",
    );
  } catch {
    // A reason that cannot be written leaves the exit status as the report.
  }
  process.exit(1);
}

// resolveConfig unwraps module namespaces, factories and `default` members.
// `enclosing` holds the objects whose `default` is being resolved: a CommonJS
// module may name itself its own default, and such an object ends the walk.
async function resolveConfig(value, allowNamedConfig, enclosing = new Set()) {
  let current = value;
  for (let i = 0; i < 8; i++) {
    if (typeof current === "function") {
      current = await current();
      allowNamedConfig = false;
      continue;
    }
    if (enclosing.has(current)) break;
    if (current !== null && typeof current === "object" && !Array.isArray(current)) {
      if (Object.prototype.hasOwnProperty.call(current, "default")) {
        const defaultValue = current.default;
        if (isModuleNamespace(current) || !hasConfigKey(current)) {
          current = defaultValue;
          allowNamedConfig = false;
          continue;
        }
        enclosing.add(current);
        const normalizedDefault = await resolveConfig(defaultValue, false, enclosing);
        if (normalizedDefault !== null && typeof normalizedDefault === "object" && !Array.isArray(normalizedDefault)) {
          current = mergeConfigObjects(normalizedDefault, current);
          allowNamedConfig = false;
          continue;
        }
      }
      if (allowNamedConfig && Object.prototype.hasOwnProperty.call(current, "config")) {
        current = current.config;
        allowNamedConfig = false;
        continue;
      }
    }
    break;
  }
  return current;
}

function isModuleNamespace(value) {
  return Object.prototype.toString.call(value) === "[object Module]";
}

function isObject(value) {
  return value !== null && typeof value === "object";
}

function hasConfigKey(value) {
  for (const key of CONFIG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      return true;
    }
  }
  return false;
}

function mergeConfigObjects(base, override) {
  const out = toSerializableConfig(base);
  for (const key of CONFIG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(override, key)) {
      out[key] = override[key];
    }
  }
  return out;
}

// toSerializableConfig copies every ITtscLintConfig key onto a plain object so
// it survives the JSON round trip to the Go sidecar. Every key is copied
// verbatim — files, ignores, extends, plugins, rules, AND format — so a config
// whose only key is "format" is not silently dropped.
function toSerializableConfig(value) {
  const out = {};
  for (const key of CONFIG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      out[key] = value[key];
    }
  }
  return out;
}

// Follow the same containing-file-relative, base-first extends chain as the
// native config reader. Each explicit base is a watch input even when it lives
// in node_modules; imports made by that base retain ordinary package boundaries.
async function collectPluginEntries(value, location, chain, graph) {
  const out = [];
  if (Array.isArray(value)) {
    for (const item of value)
      out.push(...(await collectPluginEntries(item, location, chain, graph)));
    return out;
  }
  if (!isObject(value)) return out;
  if (value.extends !== undefined && value.extends !== null) {
    if (typeof value.extends !== "string" || value.extends.trim() === "") {
      throw new Error(
        "extends must be a non-empty string path to another config file",
      );
    }
    const next = path.resolve(path.dirname(location), value.extends);
    if (chain.includes(next)) {
      throw new Error(
        "extends cycle detected: " + [...chain, next].join(" -> "),
      );
    }
    if (chain.length >= 32) {
      throw new Error(
        "extends chain exceeds the depth limit of 32: " + chain.join(" -> "),
      );
    }
    const nextUrl = graph.recordBase(next, location);
    // The owning parent evaluates typed bases under their own synthetic project.
    // A dynamic import here would give a typed base the consumer's tsconfig
    // when it falls outside this evaluator's entry manifest.
    if ([".ts", ".cts", ".mts"].includes(path.extname(next).toLowerCase())) {
      out.push({ configFile: next, chain: [...chain, next] });
    } else {
      const base = await resolveConfig(await importConfig(next, nextUrl), true);
      out.push(
        ...(await collectPluginEntries(base, next, [...chain, next], graph)),
      );
    }
  }
  if (isObject(value.plugins)) {
    for (const [namespace, plugin] of Object.entries(value.plugins)) {
      const source = extractPluginSource(plugin, location);
      if (source === undefined || source.length === 0) {
        throw new Error(
          "contributor " +
            JSON.stringify(namespace) +
            " must resolve to an object with a non-empty source string",
        );
      }
      out.push({ namespace, source });
    }
  }
  return out;
}

function extractPluginSource(value, location) {
  if (typeof value === "string") {
    value = createRequire(pathToFileURL(location))(value);
  }
  if (!isObject(value)) return undefined;
  // ESM-from-CJS interop wraps CJS modules' `exports.default` so the
  // plugin object can land under a `.default` indirection. Walk a few
  // hops so contributors authored as `export default plugin` and
  // contributors authored as plain `module.exports = plugin` both
  // resolve identically.
  let current = value;
  // Bound default-wrapper traversal so a cyclic descriptor cannot loop.
  for (let i = 0; i < 8; i++) {
    if (typeof current.source === "string") break;
    const next = current.default;
    if (!isObject(next)) break;
    current = next;
  }
  const source = current.source;
  return typeof source === "string" ? source : undefined;
}

// createDependencyGraph records the module graph one evaluation walks, through
// the resolve hook, and what every resolution in it depended on.
//
// The places a request can be found in are read before the resolver is asked. A
// module that appears while it runs then differs from the first reading at the
// end. Read afterwards, it would stand in the record of an answer that was made
// without it. Asking again would not help, because Node keeps the paths and the
// manifests it found.
function createDependencyGraph(configUrl, resolutionRoot) {
  const dependencies = new Map();
  // The first reading of each input by kind and path, recorded or not.
  const readings = new Map();
  // The places of each request, by the importer's directory.
  const searches = new Map();
  // The places of the request that is being searched. While it is set, a record
  // reads its input and is listed here instead of kept.
  let places;
  const graphNodes = new Map();
  const graphEdges = [];
  const configLocation = fileURLToPath(configUrl);
  // Every spelling of this config the module system might key an edge under.
  //
  // Which one it uses is not knowable from here, and guessing has failed in both
  // directions. A path handed in by another producer can be escaped by a rule
  // Node does not share. Node respells a resolved file module through its real
  // path unless "--preserve-symlinks" is set, so a config reached through a
  // symlinked directory is keyed by its target. And a Windows 8.3 short name is
  // not a symlink: fs.realpathSync expands it, the module resolver does not, so
  // asking the volume there produces a spelling no edge carries.
  //
  // A seed that names a URL no edge was keyed under sits on a node with no
  // outgoing edges, the walk ends immediately, and every dependency recorded
  // after the first import is demoted from watch to cache. That failure is
  // silent: the build still succeeds and simply stops reacting. Seeding every
  // spelling costs one extra queue entry and cannot be wrong.
  const configUrlSpellings = [
    ...new Set([
      configUrl,
      pathToFileURL(configLocation).href,
      pathToFileURL(realConfigLocation()).href,
    ]),
  ];
  const configEntryUrls = new Set(configUrlSpellings);
  for (const spelling of configUrlSpellings) {
    graphNodes.set(spelling, configLocation);
  }
  // reads counts the inputs whose content a record read.
  const graph = { finalizeDependencies, reads: 0, recordBase, resolve };
  recordDependency(
    "file",
    configLocation,
    configUrlSpellings,
    createHash("sha256").update(fs.readFileSync(configLocation)).digest("hex"),
  );
  recordPackageManifests(configLocation, configUrlSpellings);

  return graph;

  function resolve(specifier, context, nextResolve) {
    const parent = context.parentURL && new URL(context.parentURL).href;
    const parentLocation = graphNodes.get(parent);
    const searched =
      parentLocation === undefined
        ? []
        : requestPlaces(specifier, parent, parentLocation, context.conditions);
    let resolved;
    try {
      resolved = nextResolve(specifier, context);
    } catch (error) {
      // A config may catch a failed request and go on without the module. The
      // places that were searched then decide the answer as much as a module
      // that was found.
      for (const place of searched) recordPlace(place, [parent]);
      throw error;
    }
    if (typeof resolved.url !== "string" || !resolved.url.startsWith("file:")) {
      return resolved;
    }
    const url = new URL(resolved.url).href;
    const location = fileURLToPath(url);
    // The entry is recognized by what was asked for, not only by what came
    // back. A module URL is assigned by whoever loaded it: a compiling loader
    // can serve the config from its emitted output, and a platform can hand
    // back a different spelling of the same file. Either way the URL bears no
    // resemblance to the one this process was given, so the config's own
    // imports would be rejected here — their parent is a URL no node was
    // recorded under — and the graph would collapse to the records made before
    // the first import. The request itself is unambiguous, so it decides.
    const entry =
      configEntryUrls.has(specifier) ||
      url === new URL(configUrl).href ||
      samePhysicalPath(location, configLocation);
    if (!entry && (parent === undefined || !graphNodes.has(parent))) {
      return resolved;
    }
    graphNodes.set(url, location);
    // What a local request probes does not depend on its answer. The search of a
    // package ends where its answer lies, which the topology below records, so
    // of its places only one that has moved since it was read counts.
    for (const place of searched)
      if (isLocalModuleSpecifier(specifier) || placeMoved(place))
        recordPlace(place, [parent, url]);
    if (configEntryUrls.has(specifier) && specifier !== url) {
      graphEdges.push({
        child: url,
        packageBoundary: false,
        parent: specifier,
      });
    }
    if (parent !== undefined) {
      graphEdges.push({
        child: url,
        packageBoundary:
          pathHasNodeModules(location) && !isLocalModuleSpecifier(specifier),
        parent,
      });
      recordResolutionTopology(
        specifier,
        parent,
        url,
        location,
        context.conditions,
      );
    }
    recordDependency("file", location, [url]);
    return resolved;
  }

  // recordBase makes an extends base an entry of the graph and returns its URL.
  function recordBase(location, parentLocation) {
    const url = pathToFileURL(location).href;
    configEntryUrls.add(url);
    graphNodes.set(url, location);
    graphEdges.push({
      child: url,
      packageBoundary: false,
      parent: pathToFileURL(parentLocation).href,
    });
    recordDependency(
      "file",
      location,
      [url],
      createHash("sha256").update(fs.readFileSync(location)).digest("hex"),
    );
    recordPackageManifests(location, [url]);
    return url;
  }

  // recordDependency reads an input the first time a resolution names it. Most
  // resolutions name the same directories and manifests again, and add owners.
  //
  // finalizeDependencies reads every input once more. The signature holds the
  // time of the last change, which nothing sets back, so whatever moves in
  // between is seen there even when its content returns.
  function recordDependency(kind, location, owners, digest) {
    if (places !== undefined) {
      readInput(kind, location, digest);
      places.push({ kind, location });
      return;
    }
    if (recordAgain(kind, location, owners)) return;
    dependencies.set(kind + "\0" + location, {
      ...readInput(kind, location, digest),
      kind,
      names: undefined,
      owners: new Set(owners),
      path: location,
    });
  }

  // readInput returns the first reading of an input, which it takes now if the
  // evaluation has not met the input yet.
  function readInput(kind, location, digest) {
    const key = kind + "\0" + location;
    let reading = readings.get(key);
    if (reading === undefined) {
      const signature = dependencyMetadataSignature(location);
      graph.reads++;
      digest ??= currentDependencyDigest(kind, location);
      reading = {
        digest: signature === undefined ? "" : digest,
        identityStable: signature !== undefined,
        realpath: dependencyRealpath(location),
        signature,
      };
      readings.set(key, reading);
    }
    return reading;
  }

  // recordAgain adds the owners of an input that is recorded already, and
  // reports whether it is.
  function recordAgain(kind, location, owners) {
    const dependency = dependencies.get(kind + "\0" + location);
    if (dependency === undefined) return false;
    for (const owner of owners) dependency.owners.add(owner);
    return true;
  }

  // listPlaces runs a record that reads its inputs and keeps none of them, and
  // returns what it named.
  function listPlaces(record) {
    const outer = places;
    places = [];
    try {
      record();
      return places;
    } finally {
      places = outer;
    }
  }

  // recordPlace keeps a listed place with its first reading.
  function recordPlace({ kind, location, names }, owners) {
    if (kind === "directory") recordDirectoryDependency(location, owners, names);
    else if (kind === "level") recordSearchedLevel(location, owners);
    else recordDependency(kind, location, owners);
  }

  // placeMoved reports whether a place has changed since its first reading. The
  // times around a name that is missing belong to the folders above it, so a
  // name is judged by its digest.
  function placeMoved({ kind, location }) {
    const input = kind === "level" ? "entry" : kind;
    const reading = readings.get(input + "\0" + location);
    return input === "entry" || input === "optional-file"
      ? currentDependencyDigest(input, location) !== reading.digest
      : dependencyMetadataSignature(location) !== reading.signature;
  }

  // requestPlaces reads every place a request can be found in, once for all the
  // modules of a directory.
  function requestPlaces(specifier, parentUrl, parentLocation, conditions) {
    const key = JSON.stringify([
      path.dirname(parentLocation),
      specifier,
      conditions,
    ]);
    let found = searches.get(key);
    if (found === undefined) {
      found = listPlaces(() =>
        isLocalModuleSpecifier(specifier)
          ? recordLocalModuleTopology(specifier, parentUrl, parentLocation, [])
          : recordSearch(specifier, parentLocation, conditions),
      );
      searches.set(key, found);
    }
    return found;
  }

  function recordResolutionTopology(
    specifier,
    parentUrl,
    childUrl,
    childLocation,
    conditions,
  ) {
    const owners = [parentUrl, childUrl];
    const parentLocation = graphNodes.get(parentUrl);
    recordDirectoryDependency(path.dirname(childLocation), owners, [
      path.basename(childLocation),
    ]);
    recordPackageManifests(childLocation, owners);
    if (
      parentLocation !== undefined &&
      !isLocalModuleSpecifier(specifier) &&
      !recordPackageScopeResolution(
        specifier,
        parentLocation,
        childLocation,
        owners,
        conditions,
      )
    ) {
      recordNodeModulesSearchDirectories(
        parentLocation,
        specifier,
        childLocation,
        owners,
        conditions,
      );
    }
  }

  // recordSearch records a request for a package without its answer: the
  // importer's package scope, and then every node_modules level.
  function recordSearch(specifier, parentLocation, conditions) {
    // Neither a builtin module nor a URL of another scheme names a file.
    if (isBuiltin(specifier) || /^[a-z][a-z\d+.-]+:/i.test(specifier)) return;
    const search = (location, request) =>
      recordNodeModulesSearchDirectories(
        location,
        request,
        undefined,
        [],
        conditions,
      );
    recordPackageManifests(parentLocation, []);
    const scoped = packageScopeTarget(specifier, parentLocation, conditions);
    if (scoped !== undefined && !scoped.target.startsWith("./")) {
      search(scoped.manifest, scoped.target);
      return;
    }
    if (scoped === undefined && !specifier.startsWith("#")) {
      search(parentLocation, specifier);
      return;
    }
    // The scope decided by itself, also with an imports field that has no target
    // for the request.
    const candidate =
      scoped && packageExportsTarget(path.dirname(scoped.manifest), scoped.target);
    if (candidate !== undefined) recordPackagePathCandidate(candidate, []);
    // A runtime that chose another file is recorded by the broader search, whose
    // inputs are read for that case and are no place of this request.
    listPlaces(() => search(parentLocation, specifier));
  }

  // Node settles two kinds of bare request inside the importer's own package
  // scope instead of searching node_modules levels: a "#" subpath import through
  // the scope's imports field (PACKAGE_IMPORTS_RESOLVE), and the package's own
  // name through the scope's exports (PACKAGE_SELF_RESOLVE), which runs before
  // any node_modules level is consulted. Modeled as a node_modules search, either
  // recorded every ancestor of an importer outside the resolution root up to the
  // filesystem root, though no such directory takes part in the resolution. The
  // scope lookup does, so the manifest chain up to the scope is recorded with the
  // selected target, and an imports target naming a package continues as that
  // package's node_modules search from the scope. When the scope does not
  // reproduce the runtime's choice, false keeps the caller's broader search.
  function recordPackageScopeResolution(
    specifier,
    parentLocation,
    childLocation,
    owners,
    conditions,
  ) {
    const scoped = packageScopeTarget(specifier, parentLocation, conditions);
    if (scoped === undefined) return false;
    const { manifest, target } = scoped;
    if (!target.startsWith("./")) {
      recordPackageManifests(parentLocation, owners);
      recordNodeModulesSearchDirectories(
        manifest,
        target,
        childLocation,
        owners,
        conditions,
      );
      return true;
    }
    const candidate = packageExportsTarget(path.dirname(manifest), target);
    if (
      candidate === undefined ||
      !packagePathCandidateMatchesChild(candidate, childLocation, false)
    ) {
      return false;
    }
    recordPackageManifests(parentLocation, owners);
    recordPackagePathCandidate(candidate, owners);
    return true;
  }

  // A directory takes part in a resolution only through the names a resolver
  // probes there. With names, the record stays current while those entries hold
  // their existence, kind and link target, so a log file or a scratch module
  // beside the config changes nothing (samchon/ttsc#2146). Without names every
  // entry counts, and a directory recorded that way once stays so.
  function recordDirectoryDependency(location, owners, names) {
    const key = "directory\0" + location;
    const previous = dependencies.get(key);
    const narrowed =
      names !== undefined &&
      (previous === undefined || previous.names !== undefined);
    recordDependency("directory", location, owners);
    if (places !== undefined) {
      places.at(-1).names = names;
      return;
    }
    dependencies.get(key).names = narrowed
      ? new Set([...(previous === undefined ? [] : previous.names), ...names])
      : undefined;
  }

  // Observe one path's own existence and link topology instead of enumerating the
  // directory that contains it. A resolution trace passes through ancestors it
  // does not own -- /var on macOS is a symlink whose parent is the filesystem
  // root -- and digesting that parent both reaches outside the project boundary
  // and reads the whole directory to learn one entry's state.
  // A path candidate is observed through the directory that would own a
  // competing resolution, by the names that could win there, so a sibling winning
  // extension resolution still invalidates.
  //
  // It does not reach the filesystem root. The root owns no candidate this trace
  // could pick, and a resolution path routinely passes through an ancestor
  // directly beneath it -- /var on macOS is a symlink whose parent is the root --
  // so digesting the parent there enumerates the entire filesystem root on every
  // config load, outside the project boundary. Record that one ancestor instead.
  function recordAncestorDependency(parent, entry, root, owners, names) {
    if (parent !== root) {
      recordDirectoryDependency(parent, owners, names);
      return;
    }
    recordEntryDependency(entry, owners);
    for (const name of names)
      recordEntryDependency(path.join(parent, name), owners);
  }

  // A relative request probes the named path, then its extensions, then the
  // directory of that name. An import reads the specifier as a URL and a require
  // reads it as a path, so both spellings are recorded.
  function recordLocalModuleTopology(specifier, parentUrl, parentLocation, owners) {
    const locations = new Set();
    if (!specifier.startsWith("file:"))
      locations.add(path.resolve(path.dirname(parentLocation), specifier));
    try {
      locations.add(fileURLToPath(new URL(specifier, parentUrl)));
    } catch {
    }
    for (const location of locations) {
      recordPackagePathCandidate(location, owners);
      const parent = path.dirname(location);
      let directory = false;
      try {
        directory = parent !== location && fs.statSync(location).isDirectory();
      } catch {
      }
      if (!directory) continue;
      // A file of the same name is probed before the directory.
      recordAncestorDependency(
        parent,
        location,
        path.parse(location).root,
        owners,
        moduleCandidateNames(location),
      );
      const manifest = path.join(location, "package.json");
      if (!recordOptionalFileDependency(manifest, owners)) continue;
      try {
        const metadata = JSON.parse(fs.readFileSync(manifest, "utf8").replace(/^\uFEFF/, ""));
        if (isObject(metadata) && typeof metadata.main === "string")
          recordPackagePathCandidate(path.resolve(location, metadata.main), owners);
      } catch {
      }
    }
  }

  function recordEntryDependency(location, owners) {
    recordDependency("entry", location, owners);
  }

  // recordOptionalFileDependency reports whether the file was there when it was
  // first asked for.
  function recordOptionalFileDependency(location, owners) {
    for (const kind of ["file", "optional-file"]) {
      if (!readings.has(kind + "\0" + location)) continue;
      recordDependency(kind, location, owners);
      return kind === "file";
    }
    try {
      if (fs.statSync(location, { throwIfNoEntry: false })?.isFile()) {
        const digest = createHash("sha256")
          .update(fs.readFileSync(location))
          .digest("hex");
        recordDependency("file", location, owners, digest);
        return true;
      }
    } catch {
    }
    // This lookup already skipped the candidate. A second probe here could
    // certify a file that appeared after that decision. The closing probe
    // must compare against the original negative answer (#3377).
    recordDependency("optional-file", location, owners, MISSING_DIGEST);
    return false;
  }

  function recordPackageManifests(location, owners) {
    let current = path.dirname(location);
    while (true) {
      const manifest = path.join(current, "package.json");
      if (recordOptionalFileDependency(manifest, owners)) return;
      const parent = path.dirname(current);
      if (parent === current || path.basename(current) === "node_modules") return;
      current = parent;
    }
  }

  // recordSearchedLevel records whether a level of a failed search holds an
  // installation. Such a search ends at the root of the volume, and the listings
  // and times of the folders on the way, a home folder among them, change while a
  // config runs. Only the name itself counts there.
  function recordSearchedLevel(location, owners) {
    if (places === undefined && recordAgain("entry", location, owners)) return;
    recordEntryDependency(location, owners);
    if (places === undefined)
      dependencies.get("entry\0" + location).nameOnly = true;
    else places.at(-1).kind = "level";
  }

  // The search ends at the level that holds the child. Without a child it failed,
  // and every level up to the root of the volume took part.
  function recordNodeModulesSearchDirectories(
    parentLocation,
    specifier,
    childLocation,
    owners,
    conditions,
  ) {
    const packageName = modulePackageName(specifier);
    const scope =
      specifier.startsWith("@") && specifier.includes("/")
        ? specifier.slice(0, specifier.indexOf("/"))
        : undefined;
    let current = path.dirname(parentLocation);
    while (true) {
      const modules = path.join(current, "node_modules");
      if (childLocation === undefined) recordSearchedLevel(modules, owners);
      else recordDirectoryDependency(current, owners, ["node_modules"]);
      try {
        if (fs.statSync(modules).isDirectory()) {
          // A request that names no package leaves unknown which entry settles it.
          recordDirectoryDependency(
            modules,
            owners,
            packageName === undefined
              ? undefined
              : scope !== undefined
                ? [scope]
                : moduleCandidateNames(path.join(modules, packageName)),
          );
          if (scope !== undefined) {
            const scoped = path.join(modules, scope);
            try {
              if (fs.statSync(scoped).isDirectory()) {
                recordDirectoryDependency(
                  scoped,
                  owners,
                  packageName === undefined
                    ? undefined
                    : moduleCandidateNames(path.join(modules, packageName)),
                );
              }
            } catch {
            }
          }
          if (packageName !== undefined) {
            const selected = recordPackageCandidateTopology(
              modules,
              packageName,
              specifier,
              childLocation,
              owners,
              conditions,
            );
            if (
              selected ||
              resolvedPackageContains(modules, packageName, childLocation)
            ) {
              return;
            }
          }
        }
      } catch {
      }
      if (
        packageName === undefined &&
        samePhysicalPath(current, resolutionRoot)
      ) {
        return;
      }
      const parent = path.dirname(current);
      if (parent === current) return;
      current = parent;
    }
  }

  function recordPackageCandidateTopology(
    modules,
    packageName,
    specifier,
    childLocation,
    owners,
    conditions,
  ) {
    const packageRoot = path.join(modules, packageName);
    try {
      if (!fs.statSync(packageRoot).isDirectory()) return false;
    } catch {
      return false;
    }
    const subpath = specifier
      .slice(packageName.length)
      .replace(/^[/\\]+/, "");
    const rootTopology = recordPackageRootTopology(
      packageRoot,
      owners,
      subpath === "",
      subpath === "" ? "." : "./" + subpath.replaceAll("\\", "/"),
      childLocation,
      conditions,
    );
    if (subpath !== "" && !rootTopology.hasExports) {
      return (
        recordPackageSubpathTopology(
          packageRoot,
          subpath,
          childLocation,
          owners,
        ) || rootTopology.selected
      );
    }
    return rootTopology.selected;
  }

  function recordPackageRootTopology(
    packageRoot,
    owners,
    useMain,
    packageSubpath,
    childLocation,
    conditions,
  ) {
    const normalizedRoot = path.resolve(packageRoot);
    const manifest = path.join(normalizedRoot, "package.json");
    const legacySelected = () =>
      useMain &&
      packagePathCandidateMatchesChild(normalizedRoot, childLocation, true);
    if (!recordOptionalFileDependency(manifest, owners)) {
      recordPackageIndexCandidates(normalizedRoot, useMain, childLocation, owners);
      return { hasExports: false, selected: legacySelected() };
    }
    try {
      const value = JSON.parse(fs.readFileSync(manifest, "utf8").replace(/^\uFEFF/, ""));
      if (value !== null && typeof value === "object") {
        const hasExports =
          value.exports !== undefined && value.exports !== null;
        if (hasExports) {
          const target = selectPackageExportsTarget(
            value.exports,
            packageSubpath,
            new Set(conditions),
          );
          const candidate =
            typeof target === "string"
              ? packageExportsTarget(normalizedRoot, target)
              : undefined;
          const selected =
            candidate !== undefined &&
            packagePathCandidateMatchesChild(
              candidate,
              childLocation,
              false,
            );
          if (candidate !== undefined && (selected || places !== undefined)) {
            recordPackagePathCandidate(candidate, owners);
          }
          if (candidate !== undefined && !selected) {
            // A nearer package the search skipped starts winning the moment its
            // own active target appears, and neither the parent node_modules
            // listing nor the manifest changes when only that file is created.
            recordOptionalFileDependency(candidate, owners);
          }
          return { hasExports: true, selected };
        }
        let byMain = false;
        if (useMain && typeof value.main === "string") {
          const main = path.resolve(normalizedRoot, value.main);
          recordPackagePathCandidate(main, owners);
          byMain = packagePathCandidateMatchesChild(main, childLocation, true);
        }
        if (!byMain) {
          recordPackageIndexCandidates(normalizedRoot, useMain, childLocation, owners);
        }
        return { hasExports: false, selected: byMain || legacySelected() };
      }
    } catch {
    }
    recordPackageIndexCandidates(normalizedRoot, useMain, childLocation, owners);
    return { hasExports: false, selected: legacySelected() };
  }

  // recordPackageIndexCandidates pins the LOAD_INDEX fallbacks of a package root
  // whose manifest names no entry that exists, up to the first that is there.
  // The creation of an earlier one changes the answer, and it changes neither the
  // parent directory listing nor the manifest digest already recorded for the
  // candidate. The one that was chosen is a module of the graph, which records it
  // for its own importers alone.
  function recordPackageIndexCandidates(
    packageRoot,
    useMain,
    childLocation,
    owners,
  ) {
    if (!useMain) return;
    for (const name of ["index.js", "index.json", "index.node"]) {
      const location = path.join(packageRoot, name);
      if (
        childLocation !== undefined &&
        readings.has("file\0" + location) &&
        samePhysicalPath(location, childLocation)
      )
        return;
      if (recordOptionalFileDependency(location, owners)) return;
    }
  }

  function recordPackageSubpathTopology(
    packageRoot,
    subpath,
    childLocation,
    owners,
  ) {
    const candidate = boundedPackageTarget(packageRoot, subpath);
    if (candidate === undefined) return false;
    recordPackagePathCandidate(candidate, owners);
    let selected = packagePathCandidateMatchesChild(
      candidate,
      childLocation,
      true,
    );
    try {
      if (!fs.statSync(candidate).isDirectory()) return selected;
    } catch {
      return selected;
    }
    const manifest = path.join(candidate, "package.json");
    if (!recordOptionalFileDependency(manifest, owners)) return selected;
    try {
      const value = JSON.parse(fs.readFileSync(manifest, "utf8").replace(/^\uFEFF/, ""));
      if (value !== null && typeof value === "object") {
        if (typeof value.main === "string") {
          const main = path.resolve(candidate, value.main);
          recordPackagePathCandidate(main, owners);
          selected =
            packagePathCandidateMatchesChild(main, childLocation, true) ||
            selected;
        }
      }
    } catch {
    }
    return selected;
  }

  function recordPackagePathCandidate(
    candidate,
    owners,
    visited = new Set(),
    depth = 0,
  ) {
    const normalized = path.resolve(candidate);
    // The depth bound owns termination. A platform-wide case fold would merge
    // paths that differ only by case, which a per-directory case-sensitive
    // Windows tree keeps distinct, and would truncate a valid symlink chain.
    if (depth >= 64 || visited.has(normalized)) return;
    visited.add(normalized);
    // Node decides the format of the file it selects by the manifests above it.
    listPlaces(() => recordPackageManifests(normalized, owners));
    const parsed = path.parse(normalized);
    const components = normalized
      .slice(parsed.root.length)
      .split(path.sep)
      .filter(Boolean);
    let current = parsed.root;
    for (let index = 0; index < components.length; index++) {
      const component = components[index];
      const next = path.join(current, component);
      // Only the last component is extended by a resolver.
      const names =
        index === components.length - 1
          ? moduleCandidateNames(next)
          : [component];
      let entry;
      try {
        entry = fs.lstatSync(next);
      } catch {
        recordAncestorDependency(current, next, parsed.root, owners, names);
        return;
      }
      if (entry.isSymbolicLink()) {
        recordAncestorDependency(current, next, parsed.root, owners, names);
        try {
          const target = fs.readlinkSync(next);
          const remainder = components.slice(index + 1);
          recordPackagePathCandidate(
            path.join(path.resolve(current, target), ...remainder),
            owners,
            visited,
            depth + 1,
          );
        } catch {
        }
      }
      let isDirectory = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        try {
          isDirectory = fs.statSync(next).isDirectory();
        } catch {
          return;
        }
      }
      if (index === components.length - 1) {
        if (isDirectory)
          recordDirectoryDependency(next, owners, directoryModuleNames(next));
        else
          recordAncestorDependency(current, next, parsed.root, owners, names);
        return;
      }
      if (!isDirectory) {
        recordAncestorDependency(current, next, parsed.root, owners, names);
        return;
      }
      current = next;
    }
    // Reached only when the candidate resolved to the filesystem root itself,
    // which names no package. Record its existence, not its listing.
    if (current === parsed.root) recordEntryDependency(current, owners);
    else recordDirectoryDependency(current, owners, directoryModuleNames(current));
  }

  /**
   * The config's real path, or its declared one when the volume will not say.
   *
   * A config can disappear between the host reading it and this loader starting,
   * and a throw here would replace a precise report from the import below with a
   * crash in bookkeeping. Seeding lexically instead only risks the demotion this
   * value exists to prevent, on a file that is already gone.
   */
  function realConfigLocation() {
    try {
      return realPath(configLocation);
    } catch {
      return configLocation;
    }
  }

  function finalizeDependencies() {
    // Read before the closing observation of each directory, whose signature then
    // covers these entries back to the first record.
    const entries = new Map(
      [...dependencies.values()].map((dependency) => [
        dependency.kind + "\0" + dependency.path,
        dependency.names === undefined
          ? undefined
          : Object.fromEntries(
              [...dependency.names]
                .sort()
                .map((name) => [name, entryDigest(path.join(dependency.path, name))]),
            ),
      ]),
    );
    for (const dependency of dependencies.values()) {
      if (
        currentDependencyDigest(dependency.kind, dependency.path) !==
          dependency.digest ||
        dependencyRealpath(dependency.path) !== dependency.realpath ||
        (!dependency.nameOnly &&
          dependencyMetadataSignature(dependency.path) !== dependency.signature)
      ) {
        // It stays in the record to be watched, and proves nothing.
        dependency.digest = "";
        dependency.identityStable = false;
      }
    }
    const watched = graphWatchReachability();
    // Opt-in diagnostics for a graph that comes back empty. The only channel a
    // loader may use is stderr, because the result travels through a private file
    // that user output must not corrupt; it stays silent unless a caller asks.
    if (process.env.TTSC_LINT_DEBUG_CONFIG_GRAPH) {
      process.stderr.write(
        "@ttsc/lint: config graph " +
          JSON.stringify({
            configUrl,
            seeds: configUrlSpellings,
            nodes: [...graphNodes.keys()],
            edges: graphEdges.map((edge) => edge.parent + " -> " + edge.child),
            watched: [...watched],
          }) +
          "\n",
      );
    }
    return [...dependencies.values()].map((dependency) => ({
      digest: dependency.digest,
      entries: entries.get(dependency.kind + "\0" + dependency.path),
      identityStable: dependency.identityStable,
      kind: dependency.kind,
      path: dependency.path,
      realpath: dependency.realpath,
      scope: [...dependency.owners].some((owner) => watched.has(owner))
        ? "watch"
        : "cache",
    }));
  }

  function graphWatchReachability() {
    const adjacency = new Map();
    for (const edge of graphEdges) {
      const outgoing = adjacency.get(edge.parent) || [];
      outgoing.push(edge);
      adjacency.set(edge.parent, outgoing);
    }
    const queue = configUrlSpellings.map((url) => ({
      url,
      watched: true,
    }));
    const visited = new Set();
    const watched = new Set();
    while (queue.length !== 0) {
      const state = queue.shift();
      const key = state.url + "\0" + (state.watched ? "1" : "0");
      if (visited.has(key)) continue;
      visited.add(key);
      if (state.watched) watched.add(state.url);
      for (const edge of adjacency.get(state.url) || []) {
        const childLocation = graphNodes.get(edge.child);
        const childWatched = edge.packageBoundary
          ? false
          : childLocation !== undefined && !pathHasNodeModules(childLocation)
            ? true
            : state.watched;
        queue.push({ url: edge.child, watched: childWatched });
      }
    }
    return watched;
  }
}

function missingPathError(error) {
  return error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

function dependencyMetadataSignature(location) {
  const requested = path.resolve(location);
  let current = requested;
  for (;;) {
    try {
      const link = fs.lstatSync(current, { bigint: true });
      let target = link;
      if (link.isSymbolicLink()) {
        try { target = fs.statSync(current, { bigint: true }); }
        catch { return undefined; }
      }
      return [path.relative(current, requested), link.dev, link.ino, link.mode, link.size, link.mtimeNs, link.ctimeNs, target.dev, target.ino, target.mode, target.size, target.mtimeNs, target.ctimeNs].join(":");
    } catch (error) {
      if (!missingPathError(error)) return undefined;
      const parent = path.dirname(current);
      if (parent === current) return undefined;
      current = parent;
    }
  }
}

function currentDependencyDigest(kind, location) {
  try {
    if (kind === "directory") return directoryDigest(location);
    if (kind === "entry") return entryDigest(location);
    if (kind === "optional-file") return optionalFileDigest(location);
    return createHash("sha256").update(fs.readFileSync(location)).digest("hex");
  } catch {
    return "";
  }
}

function dependencyRealpath(location) {
  try {
    return realPath(location);
  } catch {
    return null;
  }
}

function isLocalModuleSpecifier(specifier) {
  return specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("file:") ||
    /^[A-Za-z]:[\\/]/.test(specifier);
}

function pathHasNodeModules(location) {
  return location.replaceAll("\\", "/").split("/").includes("node_modules");
}

// LOOKUP_PACKAGE_SCOPE: the nearest package.json above a module, unless a
// node_modules directory ends the walk first.
function packageScopeManifest(location) {
  let current = path.dirname(location);
  while (path.basename(current) !== "node_modules") {
    const manifest = path.join(current, "package.json");
    try {
      if (fs.statSync(manifest).isFile()) return manifest;
    } catch {
    }
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
  return undefined;
}

// packageScopeTarget returns what the importer's own package.json maps a request
// to, with the manifest, when that manifest settles the request.
function packageScopeTarget(specifier, parentLocation, conditions) {
  const imports = specifier.startsWith("#");
  const packageName = imports ? undefined : modulePackageName(specifier);
  if (!imports && packageName === undefined) return undefined;
  const manifest = packageScopeManifest(parentLocation);
  if (manifest === undefined) return undefined;
  let metadata;
  try {
    metadata = JSON.parse(fs.readFileSync(manifest, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return undefined;
  }
  if (!isObject(metadata)) return undefined;
  const selection = new Set(conditions);
  let target;
  if (imports) {
    if (!isObject(metadata.imports)) return undefined;
    target = selectPackageImportsTarget(metadata.imports, specifier, selection);
  } else {
    if (
      metadata.name !== packageName ||
      metadata.exports === undefined ||
      metadata.exports === null
    ) {
      return undefined;
    }
    target = selectPackageExportsTarget(
      metadata.exports,
      "." + specifier.slice(packageName.length),
      selection,
    );
  }
  // Only an imports target may name a package.
  return typeof target === "string" && (imports || target.startsWith("./"))
    ? { manifest, target }
    : undefined;
}

function selectPackageImportsTarget(imports, specifier, conditions) {
  if (
    Object.prototype.hasOwnProperty.call(imports, specifier) &&
    !specifier.includes("*")
  ) {
    return selectPackageTarget(imports[specifier], "", false, conditions, true);
  }
  let bestMatch = "";
  let bestSubpath = "";
  for (const key of Object.keys(imports)) {
    const wildcard = key.indexOf("*");
    if (
      wildcard === -1 ||
      key.lastIndexOf("*") !== wildcard ||
      !specifier.startsWith(key.slice(0, wildcard))
    ) {
      continue;
    }
    const trailer = key.slice(wildcard + 1);
    if (
      specifier.length < key.length ||
      !specifier.endsWith(trailer) ||
      packagePatternKeyCompare(bestMatch, key) !== 1
    ) {
      continue;
    }
    bestMatch = key;
    bestSubpath = specifier.slice(wildcard, specifier.length - trailer.length);
  }
  return bestMatch === ""
    ? undefined
    : selectPackageTarget(imports[bestMatch], bestSubpath, true, conditions, true);
}

// An imports target may name a package, which Node resolves from the scope as
// a bare specifier; a relative escape, an absolute path or a URL is invalid.
function isBarePackageImportsTarget(target) {
  if (
    target === "" ||
    target.startsWith("./") ||
    target.startsWith("../") ||
    target.startsWith("/")
  ) {
    return false;
  }
  try {
    new URL(target);
    return false;
  } catch {
    return true;
  }
}

// The names that can settle a module request for a location, in its parent. An
// installed module resolves as Node does: an existing file wins, and otherwise
// Node probes its own extensions. Elsewhere TypeScript sources and declarations
// take part too, before or instead of the JavaScript spelling that was asked.
function moduleCandidateNames(location) {
  const name = path.basename(location);
  if (pathHasNodeModules(location)) {
    try {
      if (fs.statSync(location).isFile()) return [name];
    } catch {
    }
    return NODE_MODULE_EXTENSIONS.map((extension) => name + extension);
  }
  const stem = name.replace(/\.[cm]?jsx?$/i, "");
  return [...new Set([name, stem])].flatMap((base) =>
    SOURCE_MODULE_EXTENSIONS.map((extension) => base + extension),
  );
}

// The names that settle a request for a directory itself.
function directoryModuleNames(location) {
  return ["package.json", ...moduleCandidateNames(path.join(location, "index"))];
}

function entryDigest(location) {
  let entry;
  try {
    entry = fs.lstatSync(location, { throwIfNoEntry: false });
  } catch {
  }
  if (entry === undefined) {
    return MISSING_DIGEST;
  }
  if (entry.isSymbolicLink()) {
    let target;
    try {
      target = fs.readlinkSync(location, { encoding: "buffer" });
    } catch {
      target = Buffer.from("<unreadable>");
    }
    return createHash("sha256")
      .update(Buffer.concat([Buffer.from("symlink\0"), target]))
      .digest("hex");
  }
  const kind = entry.isDirectory()
    ? "directory"
    : entry.isFile()
      ? "file"
      : "other";
  return createHash("sha256").update(kind + "\0").digest("hex");
}

function directoryDigest(location) {
  const entries = [];
  if (process.platform === "win32") {
    for (const entry of fs.readdirSync(location, { withFileTypes: true })) {
      let target = Buffer.alloc(0);
      if (entry.isSymbolicLink()) {
        try {
          target = Buffer.from(
            fs.readlinkSync(path.join(location, entry.name)),
            "utf8",
          );
        } catch {
          target = Buffer.from("<unreadable>");
        }
      }
      entries.push(directoryDigestRecord(Buffer.from(entry.name), entry, target));
    }
  } else {
    for (const entry of fs.readdirSync(
      location,
      { encoding: "buffer", withFileTypes: true },
    )) {
      let target = Buffer.alloc(0);
      if (entry.isSymbolicLink()) {
        try {
          target = fs.readlinkSync(
            Buffer.concat([
              Buffer.from(location),
              Buffer.from(path.sep),
              entry.name,
            ]),
            { encoding: "buffer" },
          );
        } catch {
          target = Buffer.from("<unreadable>");
        }
      }
      entries.push(directoryDigestRecord(entry.name, entry, target));
    }
  }
  entries.sort(Buffer.compare);
  const serialized = Buffer.concat(
    entries.flatMap((entry, index) =>
      index === 0 ? [entry] : [Buffer.from([0]), entry],
    ),
  );
  return createHash("sha256").update(serialized).digest("hex");
}

function directoryDigestRecord(name, entry, target) {
  const kind = entry.isDirectory()
    ? "directory"
    : entry.isFile()
      ? "file"
      : entry.isSymbolicLink()
        ? "symlink"
        : "other";
  return Buffer.concat([name, Buffer.from("\0" + kind + "\0"), target]);
}

function optionalFileDigest(location) {
  try {
    if (fs.statSync(location).isFile()) {
      return createHash("sha256")
        .update(Buffer.concat([Buffer.from("file\0"), fs.readFileSync(location)]))
        .digest("hex");
    }
  } catch {
  }
  return MISSING_DIGEST;
}

function selectPackageExportsTarget(
  exportsValue,
  packageSubpath,
  conditions,
) {
  let mappings = exportsValue;
  if (
    typeof mappings === "string" ||
    Array.isArray(mappings) ||
    (isObject(mappings) &&
      Object.keys(mappings).every((key) => !key.startsWith(".")))
  ) {
    if (packageSubpath !== ".") return undefined;
    return selectPackageTarget(mappings, "", false, conditions);
  }
  if (!isObject(mappings)) return undefined;
  if (
    Object.prototype.hasOwnProperty.call(mappings, packageSubpath) &&
    !packageSubpath.includes("*") &&
    !packageSubpath.endsWith("/")
  ) {
    return selectPackageTarget(
      mappings[packageSubpath],
      "",
      false,
      conditions,
    );
  }
  let bestMatch = "";
  let bestSubpath = "";
  for (const key of Object.keys(mappings)) {
    const wildcard = key.indexOf("*");
    if (
      wildcard === -1 ||
      key.lastIndexOf("*") !== wildcard ||
      !packageSubpath.startsWith(key.slice(0, wildcard))
    ) {
      continue;
    }
    const trailer = key.slice(wildcard + 1);
    if (
      packageSubpath.length < key.length ||
      !packageSubpath.endsWith(trailer) ||
      packagePatternKeyCompare(bestMatch, key) !== 1
    ) {
      continue;
    }
    bestMatch = key;
    bestSubpath = packageSubpath.slice(
      wildcard,
      packageSubpath.length - trailer.length,
    );
  }
  return bestMatch === ""
    ? undefined
    : selectPackageTarget(
        mappings[bestMatch],
        bestSubpath,
        true,
        conditions,
      );
}

function selectPackageTarget(target, subpath, pattern, conditions, imports = false) {
  if (typeof target === "string") {
    const selected = pattern ? target.replaceAll("*", subpath) : target;
    return validPackageExportsTarget(selected) ||
      (imports && isBarePackageImportsTarget(selected))
      ? selected
      : undefined;
  }
  if (Array.isArray(target)) {
    for (const item of target) {
      const selected = selectPackageTarget(
        item,
        subpath,
        pattern,
        conditions,
        imports,
      );
      if (selected !== undefined && selected !== null) return selected;
    }
    return null;
  }
  if (isObject(target)) {
    for (const [condition, value] of Object.entries(target)) {
      if (condition !== "default" && !conditions.has(condition)) continue;
      const selected = selectPackageTarget(
        value,
        subpath,
        pattern,
        conditions,
        imports,
      );
      if (selected !== undefined) return selected;
    }
    return undefined;
  }
  return target === null ? null : undefined;
}

function packagePatternKeyCompare(left, right) {
  const leftWildcard = left.indexOf("*");
  const rightWildcard = right.indexOf("*");
  const leftBase =
    leftWildcard === -1 ? left.length : leftWildcard + 1;
  const rightBase =
    rightWildcard === -1 ? right.length : rightWildcard + 1;
  if (leftBase > rightBase) return -1;
  if (rightBase > leftBase) return 1;
  if (leftWildcard === -1) return 1;
  if (rightWildcard === -1) return -1;
  if (left.length > right.length) return -1;
  if (right.length > left.length) return 1;
  return 0;
}

function packageExportsTarget(packageRoot, target) {
  if (!validPackageExportsTarget(target)) return undefined;
  try {
    // Node resolves an exports target as a URL against the package manifest,
    // so percent escapes, query strings, and fragments all take part in the
    // path it finally loads. Joining the raw target by hand diverges from that
    // whenever the target is anything but a plain relative path, and a target
    // Node resolves while this model rejects loses the selected file's
    // fingerprint, leaving a retargeted symlink cached as fresh.
    const packageUrl = pathToFileURL(path.join(packageRoot, "package.json"));
    const resolved = new URL(target, packageUrl);
    const packagePath = new URL(".", packageUrl).pathname;
    if (!resolved.pathname.startsWith(packagePath)) return undefined;
    return fileURLToPath(resolved);
  } catch {
    return undefined;
  }
}

function validPackageExportsTarget(target) {
  if (!target.startsWith("./") || /%2f|%5c/i.test(target)) return false;
  const components = target
    .slice(2)
    .replaceAll("\\", "/")
    .split("/");
  if (
    components.some(
      (component) => {
        try {
          const decoded = decodeURIComponent(component);
          return (
            decoded === "." ||
            decoded === ".." ||
            decoded.includes("/") ||
            decoded.includes("\\") ||
            decoded.toLowerCase() === "node_modules"
          );
        } catch {
          return true;
        }
      },
    )
  ) {
    return false;
  }
  return true;
}

function packagePathCandidateMatchesChild(
  candidate,
  childLocation,
  legacy,
) {
  if (childLocation === undefined) return false;
  let child;
  try {
    child = fs.realpathSync.native(childLocation);
  } catch {
    child = path.resolve(childLocation);
  }
  const candidates = legacy
    ? [
        candidate,
        candidate + ".js",
        candidate + ".json",
        candidate + ".node",
        path.join(candidate, "index.js"),
        path.join(candidate, "index.json"),
        path.join(candidate, "index.node"),
      ]
    : [candidate];
  return candidates.some((location) => {
    try {
      return sameResolutionPath(fs.realpathSync.native(location), child);
    } catch {
      return false;
    }
  });
}

function boundedPackageTarget(
  packageRoot,
  target,
) {
  const candidate = path.resolve(packageRoot, target);
  const relative = path.relative(packageRoot, candidate);
  if (
    relative === ".." ||
    relative.startsWith(".." + path.sep) ||
    path.isAbsolute(relative)
  ) {
    return undefined;
  }
  return candidate;
}

function modulePackageName(specifier) {
  if (specifier.startsWith("@")) {
    const components = specifier.split("/");
    return components.length >= 2
      ? components[0] + "/" + components[1]
      : undefined;
  }
  const [name] = specifier.split("/");
  return name && !name.startsWith("#") ? name : undefined;
}

function resolvedPackageContains(modules, packageName, childLocation) {
  try {
    const packageRoot = fs.realpathSync(path.join(modules, packageName));
    const child = fs.realpathSync(childLocation);
    const relative = path.relative(packageRoot, child);
    if (relative === "") return sameResolutionPath(packageRoot, child);
    if (
      relative === ".." ||
      relative.startsWith(".." + path.sep) ||
      path.isAbsolute(relative)
    ) return false;
    let ancestor = child;
    for (let remaining = relative.split(path.sep).length; remaining !== 0; --remaining)
      ancestor = path.dirname(ancestor);
    return sameResolutionPath(packageRoot, ancestor);
  } catch {
    return false;
  }
}

function sameResolutionPath(left, right) {
  const resolvedLeft = path.resolve(left);
  const resolvedRight = path.resolve(right);
  if (resolvedLeft === resolvedRight) return true;
  if (path.relative(resolvedLeft, resolvedRight) !== "") return false;
  try {
    const leftIdentity = fs.statSync(resolvedLeft, { bigint: true });
    const rightIdentity = fs.statSync(resolvedRight, { bigint: true });
    return leftIdentity.ino !== 0n &&
      leftIdentity.dev === rightIdentity.dev &&
      leftIdentity.ino === rightIdentity.ino;
  } catch {
    return false;
  }
}

function samePhysicalPath(left, right) {
  try {
    return sameResolutionPath(realPath(left), realPath(right));
  } catch {
    return sameResolutionPath(left, right);
  }
}

function realPath(location) {
  return fs.realpathSync.native
    ? fs.realpathSync.native(location)
    : fs.realpathSync(location);
}
