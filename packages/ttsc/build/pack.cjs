// Writes `lib/pack.js`, the one file the executable entries load.
//
// A process that starts from the plain compiler output resolves, reads and
// compiles about 300 small files before any work. The pack holds the same
// modules without their documentation, so a start reads the entry and the pack.
//
// Every separate module file stays, with its path and its content. Only the
// entries change: their first line replaces `require` by the one of the pack.
// A build by the plain compiler rewrites the entries, so it leaves no entry
// that reads a pack older than its modules.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const acorn = require("acorn");

/** Files that a process or a worker thread starts from, below the package. */
const ENTRIES = [
  "lib/compiler/internal/ResidentCheckProcessHost.js",
  "lib/compiler/internal/transformProjectWorker.js",
  "lib/launcher/internal/runtimeDependencyPrebuild.js",
  "lib/launcher/internal/runtimeHookPreload.js",
  "lib/launcher/internal/runtimeOwnerPreload.js",
  "lib/launcher/internal/watch/watchListingWorker.js",
  "lib/launcher/internal/watch/watchSnapshotWorker.js",
  "lib/launcher/internal/watch/watchTopologyWorker.js",
  "lib/launcher/ttsc.js",
  "lib/launcher/ttscserver.js",
  "lib/launcher/ttsx.js",
  "lib/plugin/internal/capabilityPluginWorker.js",
  "lib/plugin/internal/source/pluginBuildEnvironmentWorker.js",
  "lib/register.js",
];

/** CommonJS modules outside `lib` that its modules load by path. */
const COMPANIONS = [
  "driver/resolutioninputs/recorder.cjs",
  "internal/pnpm-workspace.cjs",
];

const PACK = "lib/pack.js";

/** Tells who patches the installed package which copy runs. */
const NOTICE = `// Generated. Do not patch this file. Patch the separate file of the module: it
// runs in place of its copy here. A file named .patched beside package.json makes
// every module run from its separate file.
`;

/**
 * Pack the built modules of `root` and point `entries` at the pack.
 *
 * @param {string} root Package directory.
 * @param {readonly string[]} entries Files to start from, below `root`.
 * @param {readonly string[]} companions Extra modules, below `root`.
 */
function pack(root, entries, companions) {
  const sources = {};
  const stamps = {};
  const modules = fs
    .readdirSync(path.join(root, "lib"), { recursive: true })
    .map((file) => `lib/${file.split(path.sep).join("/")}`)
    .filter((file) => file.endsWith(".js"))
    .sort();
  for (const file of [...modules, ...companions])
    if (file !== PACK && !entries.includes(file)) {
      const bytes = fs.readFileSync(path.join(root, file));
      sources[file] = strip(file, bytes.toString("utf8"));
      stamps[file] = [
        bytes.length,
        crypto.createHash("sha256").update(bytes).digest("base64"),
      ];
    }

  // Text beyond ASCII would make V8 keep the whole pack in two-byte strings.
  const table = JSON.stringify(sources, null, 1).replace(
    /[^\0-\x7f]/g,
    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  fs.writeFileSync(
    path.join(root, PACK),
    `"use strict";\n${NOTICE}module.exports = (${load.toString()})(require, module, ${table}, ${JSON.stringify(stamps)});\n`,
  );

  const directive = /^"use strict";/m;
  for (const file of entries) {
    const location = path.join(root, file);
    const source = fs.readFileSync(location, "utf8");
    if (!directive.test(source))
      throw new Error(`${file} has no "use strict" directive to extend.`);
    const relative = path.posix.relative(path.posix.dirname(file), PACK);
    const specifier = relative.startsWith(".") ? relative : `./${relative}`;
    // On the directive's own line, so every line keeps its number.
    fs.writeFileSync(
      location,
      source.replace(
        directive,
        (text) => `${text} require = require("${specifier}")(__filename);`,
      ),
    );
  }
}

/**
 * Remove every comment that has its lines to itself, keeping the line breaks.
 * The remaining code keeps its line and its column.
 */
function strip(file, source) {
  const comments = [];
  let previous = [];
  acorn.parse(source, {
    allowReturnOutsideFunction: true,
    ecmaVersion: "latest",
    onComment: (_block, _text, start, end) => comments.push({ start, end }),
    onToken: (token) => {
      // The pack compiles a module without a dynamic import callback.
      if (
        token.type === acorn.tokTypes.parenL &&
        previous.at(-1) === acorn.tokTypes._import &&
        previous.at(-2) !== acorn.tokTypes.dot
      )
        throw new Error(`${file} uses import(), which the pack cannot serve.`);
      previous = [previous.at(-1), token.type];
    },
    sourceType: "script",
  });
  let output = "";
  let position = 0;
  for (const { start, end } of comments) {
    const before = source.lastIndexOf("\n", start - 1) + 1;
    const newline = source.indexOf("\n", end);
    const after = newline === -1 ? source.length : newline;
    // `position` can pass `before` only on a line that holds two comments.
    if (
      before < position ||
      source.slice(before, start).trim() !== "" ||
      source.slice(end, after).trim() !== ""
    )
      continue;
    output += source.slice(position, before);
    output += source.slice(start, end).replace(/[^\n]+/g, "");
    position = after;
  }
  return output + source.slice(position);
}

/**
 * Body of the pack. It is written there as text, so it uses only its arguments.
 *
 * It returns a function that gives the `require` of one module file. That
 * `require` takes a packed module from the pack and leaves everything else to
 * Node. Each packed module is an ordinary `Module` in `require.cache` under
 * its real filename. A module already loaded from its file is therefore shared,
 * and a later load of the file finds the packed one.
 *
 * WARNING (samchon/ttsc#2522): the pack is a copy, so an edit of a separate file
 * did nothing. A patched package therefore gets Node's own `require`. pnpm and
 * Yarn name the folder of a patched package after the patch, and Bun leaves a
 * file in the package. `patch-package`, and pnpm with hoisted packages, leave
 * nothing there, so the `patches` folder beside the `node_modules` tells. Yarn's
 * `node-modules` linker names the patch only in the state file of the project.
 * Both hold for every copy of ttsc there. The stores name a patched package by
 * the same marks (`packageBuildLabel`); change both together.
 *
 * WARNING (samchon/ttsc#2483): an edit by hand, or by a tool with a patch folder
 * of another name, leaves no mark. Each module therefore asks once for the size
 * and time of its separate file before it runs from the pack, one request where
 * Node's loader makes several and reads the file. Another size is an edit. A
 * file written later than the pack is compared by content. The slack covers an
 * installer that writes the files one after another, and a file beyond it costs
 * one read. So one edit stays unseen: same length, and no later than the slack.
 */
function load(native, owner, sources, stamps) {
  const Module = native("node:module");
  const path = native("node:path");
  const vm = native("node:vm");
  const fs = native("node:fs");
  const root = path.dirname(path.dirname(owner.filename)) + path.sep;
  const patched = () => {
    if (
      /[\\/](?:[^\\/]*_patch_hash=|ttsc-patch-)[^\\/]*[\\/]/.test(root) ||
      fs
        .readdirSync(root)
        .some((name) =>
          /^\.(?:patched$|patch-package\.json$|bun-tag-)/.test(name),
        )
    )
      return true;
    let folder = path.dirname(root);
    while (folder !== path.dirname(folder)) {
      const installed = path.basename(folder) === "node_modules";
      folder = path.dirname(folder);
      const patches = path.join(folder, "patches");
      if (
        installed &&
        fs.statSync(patches, { throwIfNoEntry: false })?.isDirectory() &&
        fs
          .readdirSync(patches)
          .some((name) => /(?:^|\+\+)ttsc[+@.].*patch$/.test(name))
      )
        return true;
      const state = path.join(folder, "node_modules", ".yarn-state.yml");
      if (fs.existsSync(state))
        return fs.readFileSync(state, "utf8").includes('\n"ttsc@patch:');
    }
    return false;
  };
  if (patched()) return Module.createRequire;
  // Behind the load hooks of another preload, some Node releases give an
  // imported module a `require` without its cache.
  const cache = native.cache ?? Module.createRequire(owner.filename).cache;

  /** Filename of the packed module that `request` names, if it names one. */
  const locate = (directory, request) => {
    if (typeof request !== "string") return undefined;
    if (!path.isAbsolute(request) && !/^\.\.?[\\/]/.test(request))
      return undefined;
    const file = path.resolve(directory, request);
    if (!file.startsWith(root)) return undefined;
    const key = file.slice(root.length).split(path.sep).join("/");
    for (const candidate of [key, `${key}.js`, `${key}/index.js`])
      if (Object.hasOwn(sources, candidate)) return path.join(root, candidate);
    return undefined;
  };

  const SLACK = 2_000;
  let written;
  /** Whether the separate file of a packed module no longer holds its text. */
  const edited = (filename, key) => {
    const stat = fs.statSync(filename, { throwIfNoEntry: false });
    if (stat === undefined) return false;
    const [size, digest] = stamps[key];
    if (stat.size !== size) return true;
    written ??= fs.statSync(owner.filename).mtimeMs;
    return (
      stat.mtimeMs > written + SLACK &&
      native("node:crypto")
        .createHash("sha256")
        .update(fs.readFileSync(filename))
        .digest("base64") !== digest
    );
  };

  const evaluate = (filename) => {
    const cached = cache[filename];
    if (cached !== undefined) return cached.exports;
    const key = filename.slice(root.length).split(path.sep).join("/");
    // Node loads the edited file, and what that file requires, from the disk.
    if (edited(filename, key)) return native(filename);
    const module = new Module(filename, owner);
    module.filename = filename;
    module.paths = owner.paths;
    cache[filename] = module;
    try {
      vm.compileFunction(
        sources[key],
        ["exports", "require", "module", "__filename", "__dirname"],
        { filename },
      ).call(
        module.exports,
        module.exports,
        requireFrom(filename),
        module,
        filename,
        path.dirname(filename),
      );
      module.loaded = true;
    } catch (error) {
      delete cache[filename];
      throw error;
    }
    return module.exports;
  };

  const requireFrom = (filename) => {
    const directory = path.dirname(filename);
    let own;
    // A package name resolves alike from the whole package. A path does not,
    // and a resolve hook must see it as written, with its real parent.
    const outside = (request) =>
      /^\.\.?(?:[\\/]|$)/.test(request)
        ? (own ??= Module.createRequire(filename))
        : native;
    const require = (request) => {
      const packed = locate(directory, request);
      return packed === undefined
        ? outside(request)(request)
        : evaluate(packed);
    };
    require.resolve = (request, options) =>
      (options === undefined ? locate(directory, request) : undefined) ??
      outside(request).resolve(request, options);
    require.resolve.paths = (request) => outside(request).resolve.paths(request);
    require.cache = cache;
    require.extensions = native.extensions;
    require.main = native.main;
    return require;
  };
  return requireFrom;
}

module.exports = { ENTRIES, pack };

if (require.main === module)
  pack(path.resolve(__dirname, ".."), ENTRIES, COMPANIONS);
