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
const {
  createRequire,
  isBuiltin,
  registerHooks,
  syncBuiltinESMExports,
} = require("node:module");
const path = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");

const MISSING_DIGEST = createHash("sha256").update("missing\0").digest("hex");

// A walk that ends at whatever module it finds first.
const ANY_MODULE = Symbol("any module");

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

// The variables that no record holds. ttsc sets its own for each process that it
// starts and gives each a scratch folder, so the plugin factory and the native
// host never agree about them. Node reads the last one when it loads a module.
const PRIVATE_VARIABLES = "TTS[CX]_.*|TE?MP|TMPDIR|WATCH_REPORT_DEPENDENCIES";
// What a package manager and a shell say about the script that runs. The
// packages of a workspace differ in it, so a listing leaves it out.
const SCRIPT_VARIABLES =
  "(?:npm|NPM)_.*|PNPM_PACKAGE_NAME|INIT_CWD|OLDPWD|PWD|SHLVL|_";

module.exports = {
  createDependencyGraph,
  createEnvironmentRecord,
  evaluateLintConfig,
  runLintConfigLoader,
};

// runLintConfigLoader is the whole program of a loader process. The result
// travels through a private file, because user code may write to stdout. The
// last argument tells that the process compiles the modules it loads.
async function runLintConfigLoader(
  configUrl,
  resolutionRoot,
  configChain,
  outputPath,
  compiled,
) {
  let graph;
  let environment;
  try {
    graph = createDependencyGraph(configUrl, path.resolve(resolutionRoot));
    environment = createEnvironmentRecord();
    const answer = await evaluateLintConfig(
      configUrl,
      resolutionRoot,
      configChain,
      { compiled, environment, graph },
    );
    let result;
    try {
      result = JSON.stringify(answer);
    } catch (error) {
      // Contributors are read from live objects, so a caller that asked for
      // them does not depend on what JSON can hold.
      if (answer.entries === undefined) throw error;
      result = JSON.stringify({ ...answer, value: undefined });
    }
    fs.writeFileSync(outputPath, result, "utf8");
  } catch (error) {
    reportLoaderFailure(error, graph, environment, outputPath);
  }
}

// evaluateLintConfig imports a config and resolves what it exports. The chain
// names the config files whose extends led here, or is null when the caller
// reads the config alone and resolves neither its contributors nor its bases.
// The caller reports a config that is no object, so it gets no value. One that
// needs the inputs of a failure too brings the records that hold them.
//
// Resolving and compiling a module is no work of the config, so what these ask
// the environment is not recorded. The load hook is registered only where a
// module is compiled, because on some releases of plain Node its mere presence
// changes what an imported CommonJS module can require.
async function evaluateLintConfig(
  configUrl,
  resolutionRoot,
  configChain,
  {
    compiled = false,
    environment = createEnvironmentRecord(),
    graph = createDependencyGraph(configUrl, path.resolve(resolutionRoot)),
  } = {},
) {
  const quiet = (hook) => (request, context, next) =>
    environment.quietly(() => hook(request, context, next));
  const hooks = registerHooks({
    resolve: quiet(graph.resolve),
    ...(compiled && {
      load: quiet((url, context, nextLoad) => nextLoad(url, context)),
    }),
  });
  try {
    process.env = environment.observed;
    // An import of `env` from node:process holds the object of the last sync.
    syncBuiltinESMExports();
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
    return {
      dependencies: graph.finalizeDependencies(),
      entries,
      environment: environment.finalize(),
      value,
    };
  } finally {
    process.env = environment.original;
    syncBuiltinESMExports();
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
//
// A failure stands until one of its inputs changes, and the broken file can be
// one the config imports. So the envelope names what was read until then. A
// failure without a graph, or whose record cannot be finished, has its reason
// alone (samchon/ttsc#3898).
function reportLoaderFailure(error, graph, environment, outputPath) {
  // The trailing newline ends the stack as a line of its own. Without it the
  // parent's own message, written to this same stream, starts mid-line.
  process.stderr.write(
    (error && error.stack ? error.stack : String(error)) + "\n",
  );
  let dependencies;
  try {
    dependencies = graph?.finalizeDependencies();
  } catch {
  }
  try {
    fs.writeFileSync(
      outputPath,
      JSON.stringify({
        __ttscLoaderError:
          error && error.message ? String(error.message) : String(error),
        dependencies,
        environment: environment?.finalize(),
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
  if (value.plugins !== undefined && value.plugins !== null) {
    if (!isObject(value.plugins) || Array.isArray(value.plugins)) {
      throw new Error("plugins must be an object of contributors by namespace");
    }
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

// createEnvironmentRecord observes what one evaluation asks the environment
// (samchon/ttsc#3906).
//
// Its answer is a question, which the process that keeps the evaluation answers
// from its own environment: the names that were asked for, set or not, and
// whether the environment was listed. The values stay out, since the config can
// have written them itself.
//
// A copy lists the names and then reads each one, as a spread and a child
// process without an environment of its own do. It depends on every value, but
// asks for none by its name. So the reads count by their names until the last
// one shows a copy. A loop that picks a few names, or a package that lists them
// without a value, depends on no more than that.
//
// Object.getOwnPropertyDescriptors takes every value with the same calls that
// Object.keys makes, so it counts as a listing of names. Native code, a worker
// thread and util.inspect reach the variables around this object. Nothing
// observes them.
function createEnvironmentRecord(original = process.env) {
  const unrecorded = new RegExp(
    "^(?:" + PRIVATE_VARIABLES + ")$",
    process.platform === "win32" ? "i" : "",
  );
  const reads = new Set();
  let listing;
  // Of the names of the last listing, those that nothing described and nothing
  // read since, and those that a read since then recorded.
  let undescribed = new Set();
  let unread = new Set();
  let copied = new Set();
  let muted = 0;
  const observed = new Proxy(original, {
    get(target, name) {
      if (muted === 0) {
        const listed = unread.delete(name);
        if (recordRead(name) && listed) copied.add(name);
        if (listed && unread.size === 0) {
          listing.values = true;
          for (const copy of copied) reads.delete(copy);
        }
      }
      return target[name];
    },
    // Without this trap Node refuses the assignment, because it arrives as the
    // definition of a property that states a value alone.
    set(target, name, value) {
      target[name] = value;
      return true;
    },
    has(target, name) {
      if (muted === 0) recordRead(name);
      return name in target;
    },
    // A listing of the enumerable names describes each of them once.
    getOwnPropertyDescriptor(target, name) {
      if (muted === 0 && !undescribed.delete(name)) recordRead(name);
      return Reflect.getOwnPropertyDescriptor(target, name);
    },
    ownKeys(target) {
      const names = Reflect.ownKeys(target);
      if (muted === 0) {
        listing ??= {
          values: false,
          unlisted: "^(?:" + PRIVATE_VARIABLES + "|" + SCRIPT_VARIABLES + ")$",
        };
        undescribed = new Set(names);
        unread = new Set(names);
        copied = new Set();
      }
      return names;
    },
  });
  return { finalize, observed, original, quietly };

  // finalize returns the question. `unlisted` matches the names that a listing
  // leaves out, in the syntax that JavaScript and Go share. On Windows it is
  // asked about names in upper case.
  function finalize() {
    return { reads: [...reads].sort(), listing };
  }

  // quietly runs work that is not the config's own.
  function quietly(run) {
    muted++;
    try {
      return run();
    } finally {
      muted--;
    }
  }

  // recordRead reports whether the name is new to the record.
  function recordRead(name) {
    if (
      typeof name !== "string" ||
      name === "" ||
      reads.has(name) ||
      unrecorded.test(name)
    )
      return false;
    reads.add(name);
    return true;
  }
}

// createDependencyGraph records the module graph one evaluation walks, through
// the resolve hook, and what every resolution in it depended on.
//
// The places a request can be found in are read before the resolver is asked. A
// module that appears while it runs then differs from the first reading at the
// end. Read afterwards, it would stand in the record of an answer that was made
// without it. Asking again would not help, because Node keeps the paths and the
// manifests it found.
//
// A graph has thousands of requests, most of them for a place that was read
// already. The modules of a directory therefore share the walk of a request, and
// each input is read once in a walk and once at the end.
function createDependencyGraph(configUrl, resolutionRoot) {
  const dependencies = new Map();
  // The first reading of each input by kind and path, recorded or not.
  const readings = new Map();
  // The manifests of the packages that were walked, as they were first read.
  const manifests = new Map();
  // The walks of each request, by the importer's directory.
  const searches = new Map();
  // The places of the walk that is running.
  let places = [];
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
  // reads counts how often the content of an input was read.
  const graph = { finalizeDependencies, reads: 0, recordBase, resolve };
  recordEntryModule(configLocation, configUrlSpellings);

  return graph;

  function resolve(specifier, context, nextResolve) {
    const parent = context.parentURL && new URL(context.parentURL).href;
    const parentLocation = graphNodes.get(parent);
    const search =
      parentLocation === undefined
        ? undefined
        : requestSearch(specifier, parent, parentLocation, context.conditions);
    let resolved;
    try {
      resolved = nextResolve(specifier, context);
    } catch (error) {
      // A config may catch a failed request and go on without the module. The
      // places that were searched then decide the answer as much as a module
      // that was found. A folder that is new takes the walk past the one that
      // lacked it, which is then found at the end.
      if (search !== undefined) {
        recordPlaces(failedPlaces(search), [parent]);
        search.owners.add(parent);
      }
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
    if (!entry && search === undefined) {
      return resolved;
    }
    graphNodes.set(url, location);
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
      recordPlaces(
        search === undefined
          ? listPlaces(() => listModule(location))
          : answeredPlaces(search, location),
        [parent, url],
      );
      // The answer ended the search, so what lay beyond it is no input. One that
      // moved while the resolver ran is found at the end.
      if (search !== undefined) search.owners.add(parent).add(url);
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
    recordEntryModule(location, [url]);
    return url;
  }

  // recordEntryModule records a config, which the evaluation loads by its path.
  function recordEntryModule(location, owners) {
    recordDependency(
      "file",
      location,
      owners,
      createHash("sha256").update(fs.readFileSync(location)).digest("hex"),
    );
    recordPlaces(listPlaces(() => listPackageManifests(location)), owners);
  }

  // recordDependency makes an input part of the record, with its first reading,
  // or adds owners to one that is recorded already.
  //
  // finalizeDependencies reads every input once more. The signature holds the
  // time of the last change, which nothing sets back, so whatever moves in
  // between is seen there even when its content returns.
  function recordDependency(kind, location, owners, digest) {
    const key = kind + "\0" + location;
    let dependency = dependencies.get(key);
    if (dependency === undefined) {
      dependency = {
        ...readInput(kind, location, digest),
        kind,
        names: undefined,
        owners: new Set(),
        path: location,
      };
      dependencies.set(key, dependency);
    }
    for (const owner of owners) dependency.owners.add(owner);
    return dependency;
  }

  // readInput returns the first reading of an input, which it takes now if the
  // evaluation has not met the input yet.
  function readInput(kind, location, digest) {
    const key = kind + "\0" + location;
    let reading = readings.get(key);
    if (reading === undefined) {
      const signature = dependencyMetadataSignature(location);
      digest ??= currentDependencyDigest(kind, location);
      graph.reads++;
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

  // inputMoved reads an input again and reports whether it differs from its
  // first reading. The times around a name that is missing belong to the folders
  // above it, so nameOnly leaves the signature out.
  function inputMoved(kind, location, reading, nameOnly) {
    graph.reads++;
    return (
      currentDependencyDigest(kind, location) !== reading.digest ||
      dependencyRealpath(location) !== reading.realpath ||
      (!nameOnly && dependencyMetadataSignature(location) !== reading.signature)
    );
  }

  // listPlaces runs a walk and returns the places it named. Their owners are
  // those the places were recorded for.
  function listPlaces(walk) {
    const outer = places;
    places = [];
    try {
      walk();
      return { owners: new Set(), places };
    } finally {
      places = outer;
    }
  }

  // list names a place of the running walk and reads it if nothing has yet. A
  // "level" is the entry of a node_modules directory a search asked for, of
  // which only the name counts.
  function list(kind, location, names) {
    readInput(kind === "level" ? "entry" : kind, location);
    places.push({ kind, location, names });
  }

  // recordPlaces makes the places of a walk inputs of owners. A directory takes
  // part in a resolution only through the names a resolver probes there. With
  // names, the record stays current while those entries hold their existence,
  // kind and link target, so a log file or a scratch module beside the config
  // changes nothing (samchon/ttsc#2146). Without names every entry counts, and a
  // directory recorded that way once stays so.
  function recordPlaces(walked, owners) {
    const fresh = owners.filter((owner) => !walked.owners.has(owner));
    if (fresh.length === 0) return;
    for (const owner of fresh) walked.owners.add(owner);
    for (const { kind, location, names } of walked.places) {
      const input = kind === "level" ? "entry" : kind;
      const known = dependencies.has(input + "\0" + location);
      const dependency = recordDependency(input, location, fresh);
      if (kind === "level" && !known) dependency.nameOnly = true;
      if (kind !== "directory") continue;
      if (names === undefined) dependency.names = undefined;
      else if (!known) dependency.names = new Set(names);
      else for (const name of names) dependency.names?.add(name);
    }
  }

  // requestSearch walks the places a request can be found in, before anything
  // answers it and once for all the modules of a directory. The walk ends where
  // a module is found, as the resolver's does.
  function requestSearch(specifier, parentUrl, parentLocation, conditions) {
    const key = JSON.stringify([
      path.dirname(parentLocation),
      specifier,
      conditions,
    ]);
    let search = searches.get(key);
    if (search === undefined) {
      const local = isLocalModuleSpecifier(specifier);
      const walk = (childLocation) =>
        listPlaces(() => {
          if (local) listLocalModule(specifier, parentUrl, parentLocation);
          else
            listPackageRequest(
              specifier,
              parentLocation,
              childLocation,
              conditions,
            );
          if (typeof childLocation === "string") listModule(childLocation);
        });
      search = {
        ahead: walk(ANY_MODULE),
        answers: new Map(),
        failure: undefined,
        local,
        // The modules of the graph that asked for it, answered or not, and those
        // that answered.
        owners: new Set(),
        walk,
      };
      searches.set(key, search);
    }
    return search;
  }

  // failedPlaces returns the places of a request without an answer. What a local
  // request probes does not depend on the answer. The search of a package goes
  // on where the walk ahead ended.
  function failedPlaces(search) {
    if (search.local) return search.ahead;
    return (search.failure ??= search.walk(undefined));
  }

  // answeredPlaces returns the places that decided for a module.
  function answeredPlaces(search, childLocation) {
    let answer = search.answers.get(childLocation);
    if (answer === undefined) {
      answer = search.local
        ? {
            owners: new Set(),
            places: [
              ...search.ahead.places,
              ...listPlaces(() => listModule(childLocation)).places,
            ],
          }
        : search.walk(childLocation);
      search.answers.set(childLocation, answer);
    }
    return answer;
  }

  // listModule lists what a found module depends on beside its content.
  function listModule(location) {
    list("directory", path.dirname(location), [path.basename(location)]);
    listPackageManifests(location);
  }

  // listPackageRequest lists the places of a request that names no path. The
  // walk ends at childLocation. Without one it lists what a failed request
  // passed, and with ANY_MODULE it ends where a resolver finds a module.
  //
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
  // reproduce the runtime's choice, the broader search is listed.
  function listPackageRequest(
    specifier,
    parentLocation,
    childLocation,
    conditions,
  ) {
    const answered = typeof childLocation === "string";
    if (!answered) {
      // Neither a builtin module nor a URL of another scheme names a file.
      if (isBuiltin(specifier) || /^[a-z][a-z\d+.-]+:/i.test(specifier)) return;
      listPackageManifests(parentLocation);
    }
    const scoped = packageScopeTarget(specifier, parentLocation, conditions);
    if (answered && scoped !== undefined) listPackageManifests(parentLocation);
    if (scoped !== undefined && !scoped.target.startsWith("./")) {
      listNodeModulesSearch(
        scoped.manifest,
        scoped.target,
        childLocation,
        conditions,
      );
      return;
    }
    const candidate =
      scoped &&
      packageExportsTarget(path.dirname(scoped.manifest), scoped.target);
    if (
      candidate !== undefined &&
      (!answered ||
        packagePathCandidateMatchesChild(candidate, childLocation, false))
    ) {
      listPackagePathCandidate(candidate);
      return;
    }
    // The scope decided by itself, also with an imports field that has no target
    // for the request.
    if (!answered && (scoped !== undefined || specifier.startsWith("#")))
      return;
    listNodeModulesSearch(parentLocation, specifier, childLocation, conditions);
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
  // config load, outside the project boundary. List that one ancestor instead.
  function listAncestor(parent, entry, root, names) {
    if (parent !== root) {
      list("directory", parent, names);
      return;
    }
    list("entry", entry);
    for (const name of names) list("entry", path.join(parent, name));
  }

  // A relative request probes the named path, then its extensions, then the
  // directory of that name. An import reads the specifier as a URL and a require
  // reads it as a path, so both spellings are listed.
  function listLocalModule(specifier, parentUrl, parentLocation) {
    const locations = new Set();
    if (!specifier.startsWith("file:"))
      locations.add(path.resolve(path.dirname(parentLocation), specifier));
    try {
      locations.add(fileURLToPath(new URL(specifier, parentUrl)));
    } catch {
    }
    for (const location of locations) {
      listPackagePathCandidate(location);
      const parent = path.dirname(location);
      let directory = false;
      try {
        directory = parent !== location && fs.statSync(location).isDirectory();
      } catch {
      }
      if (!directory) continue;
      // A file of the same name is probed before the directory.
      listAncestor(
        parent,
        location,
        path.parse(location).root,
        moduleCandidateNames(location),
      );
      const main = readManifest(path.join(location, "package.json"))?.main;
      if (typeof main === "string")
        listPackagePathCandidate(path.resolve(location, main));
    }
  }

  // listOptionalFile reports whether the file was there when it was first asked
  // for.
  function listOptionalFile(location) {
    for (const kind of ["file", "optional-file"]) {
      if (!readings.has(kind + "\0" + location)) continue;
      list(kind, location);
      return kind === "file";
    }
    try {
      if (fs.statSync(location, { throwIfNoEntry: false })?.isFile()) {
        const digest = createHash("sha256")
          .update(fs.readFileSync(location))
          .digest("hex");
        readInput("file", location, digest);
        list("file", location);
        return true;
      }
    } catch {
    }
    // This lookup already skipped the candidate. A second probe here could
    // certify a file that appeared after that decision. The closing probe
    // must compare against the original negative answer (#3377).
    readInput("optional-file", location, MISSING_DIGEST);
    list("optional-file", location);
    return false;
  }

  function listPackageManifests(location) {
    let current = path.dirname(location);
    while (true) {
      if (listOptionalFile(path.join(current, "package.json"))) return;
      const parent = path.dirname(current);
      if (parent === current || path.basename(current) === "node_modules") return;
      current = parent;
    }
  }

  // readManifest lists a manifest and returns its object, or nothing when the
  // file is missing or holds none.
  function readManifest(location) {
    if (!listOptionalFile(location)) return undefined;
    if (!manifests.has(location)) {
      let value;
      try {
        value = JSON.parse(fs.readFileSync(location, "utf8").replace(/^\uFEFF/, ""));
      } catch {
      }
      manifests.set(location, isObject(value) ? value : undefined);
    }
    return manifests.get(location);
  }

  // The search ends at the level that holds the child. Without a child it failed,
  // and every level up to the root of the volume took part. The listings and
  // times of the folders on the way, a home folder among them, change while a
  // config runs, so such a level is listed by its name alone.
  function listNodeModulesSearch(
    parentLocation,
    specifier,
    childLocation,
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
      if (typeof childLocation === "string")
        list("directory", current, ["node_modules"]);
      else list("level", modules);
      try {
        if (fs.statSync(modules).isDirectory()) {
          // A request that names no package leaves unknown which entry settles it.
          list(
            "directory",
            modules,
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
                list(
                  "directory",
                  scoped,
                  packageName === undefined
                    ? undefined
                    : moduleCandidateNames(path.join(modules, packageName)),
                );
              }
            } catch {
            }
          }
          if (packageName !== undefined) {
            const selected = listPackageCandidate(
              modules,
              packageName,
              specifier,
              childLocation,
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

  function listPackageCandidate(
    modules,
    packageName,
    specifier,
    childLocation,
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
    const root = listPackageRoot(
      packageRoot,
      subpath === "",
      subpath === "" ? "." : "./" + subpath.replaceAll("\\", "/"),
      childLocation,
      conditions,
    );
    if (subpath !== "" && !root.hasExports) {
      return (
        listPackageSubpath(packageRoot, subpath, childLocation) || root.selected
      );
    }
    return root.selected;
  }

  function listPackageRoot(
    packageRoot,
    useMain,
    packageSubpath,
    childLocation,
    conditions,
  ) {
    const normalizedRoot = path.resolve(packageRoot);
    const value = readManifest(path.join(normalizedRoot, "package.json"));
    if (value?.exports !== undefined && value.exports !== null) {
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
        packagePathCandidateMatchesChild(candidate, childLocation, false);
      if (selected) {
        listPackagePathCandidate(candidate);
      } else if (candidate !== undefined) {
        // A nearer package the search skipped starts winning the moment its
        // own active target appears, and neither the parent node_modules
        // listing nor the manifest changes when only that file is created.
        listOptionalFile(candidate);
      }
      return { hasExports: true, selected };
    }
    if (!useMain) return { hasExports: false, selected: false };
    if (typeof value?.main === "string") {
      const main = path.resolve(normalizedRoot, value.main);
      listPackagePathCandidate(main);
      if (packagePathCandidateMatchesChild(main, childLocation, true))
        return { hasExports: false, selected: true };
    }
    listPackageIndexCandidates(normalizedRoot, childLocation);
    return {
      hasExports: false,
      selected: packagePathCandidateMatchesChild(
        normalizedRoot,
        childLocation,
        true,
      ),
    };
  }

  // listPackageIndexCandidates pins the LOAD_INDEX fallbacks of a package root
  // whose manifest names no entry that exists, up to the first that is there.
  // The creation of an earlier one changes the answer, and it changes neither the
  // parent directory listing nor the manifest digest already recorded for the
  // candidate. The one that was chosen is a module of the graph, which records it
  // for its own importers alone. If a walk has missed it before, it is new.
  function listPackageIndexCandidates(packageRoot, childLocation) {
    for (const name of ["index.js", "index.json", "index.node"]) {
      const location = path.join(packageRoot, name);
      if (
        packagePathCandidateMatchesChild(location, childLocation, false) &&
        !readings.has("optional-file\0" + location)
      )
        return;
      if (listOptionalFile(location)) return;
    }
  }

  function listPackageSubpath(packageRoot, subpath, childLocation) {
    const candidate = boundedPackageTarget(packageRoot, subpath);
    if (candidate === undefined) return false;
    listPackagePathCandidate(candidate);
    const selected = packagePathCandidateMatchesChild(
      candidate,
      childLocation,
      true,
    );
    try {
      if (!fs.statSync(candidate).isDirectory()) return selected;
    } catch {
      return selected;
    }
    const value = readManifest(path.join(candidate, "package.json"));
    if (typeof value?.main !== "string") return selected;
    const main = path.resolve(candidate, value.main);
    listPackagePathCandidate(main);
    return (
      packagePathCandidateMatchesChild(main, childLocation, true) || selected
    );
  }

  function listPackagePathCandidate(candidate, visited = new Set(), depth = 0) {
    const normalized = path.resolve(candidate);
    // The depth bound owns termination. A platform-wide case fold would merge
    // paths that differ only by case, which a per-directory case-sensitive
    // Windows tree keeps distinct, and would truncate a valid symlink chain.
    if (depth >= 64 || visited.has(normalized)) return;
    visited.add(normalized);
    // Node decides the format of the file it selects by the manifests above it.
    // They are read now and listed with the module, if this becomes one.
    listPlaces(() => listPackageManifests(normalized));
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
        listAncestor(current, next, parsed.root, names);
        return;
      }
      if (entry.isSymbolicLink()) {
        listAncestor(current, next, parsed.root, names);
        try {
          const target = fs.readlinkSync(next);
          const remainder = components.slice(index + 1);
          listPackagePathCandidate(
            path.join(path.resolve(current, target), ...remainder),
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
        if (isDirectory) list("directory", next, directoryModuleNames(next));
        else listAncestor(current, next, parsed.root, names);
        return;
      }
      if (!isDirectory) {
        listAncestor(current, next, parsed.root, names);
        return;
      }
      current = next;
    }
    // Reached only when the candidate resolved to the filesystem root itself,
    // which names no package. List its existence, not its entries.
    if (current === parsed.root) list("entry", current);
    else list("directory", current, directoryModuleNames(current));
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
    recordMovedPlaces();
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
        inputMoved(
          dependency.kind,
          dependency.path,
          dependency,
          dependency.nameOnly,
        )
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

  // recordMovedPlaces records what a walk read ahead of the resolver, the walk
  // behind it left out and something has changed since. Each such place is read
  // once more, however many requests share it.
  function recordMovedPlaces() {
    const moved = new Map();
    for (const { ahead, owners } of searches.values()) {
      if (owners.size === 0) continue;
      const late = ahead.places.filter(({ kind, location }) => {
        const input = kind === "level" ? "entry" : kind;
        const key = input + "\0" + location;
        if (!moved.has(key))
          moved.set(
            key,
            !dependencies.has(key) &&
              inputMoved(
                input,
                location,
                readings.get(key),
                input === "entry" || input === "optional-file",
              ),
          );
        return moved.get(key);
      });
      recordPlaces({ owners: new Set(), places: late }, [...owners]);
    }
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

function isFile(location) {
  try {
    return fs.statSync(location).isFile();
  } catch {
    return false;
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
  if (childLocation === ANY_MODULE) return candidates.some(isFile);
  let child;
  try {
    child = fs.realpathSync.native(childLocation);
  } catch {
    child = path.resolve(childLocation);
  }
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
  if (typeof childLocation !== "string") return false;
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
