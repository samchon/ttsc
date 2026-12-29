// Writes `lib/pack.txt`, the text of every module in one file, `lib/pack.js`,
// which loads the modules of the executable entries from it, and
// `lib/contents.js`, which tells whether a separate file still holds the text
// that was packed.
//
// A process that starts from the plain compiler output resolves, reads and
// compiles about 300 small files before any work. The pack holds the same
// modules without their documentation, so a start reads the entry and these
// three. The text is no part of `lib/pack.js`: every thread would parse all of
// it, and keep it in its heap, for the few modules it runs.
//
// Every separate module file stays, with its path, its lines and its columns,
// but without its documentation: a process that loads `ttsc` as a library keeps
// the text of each file it runs in its heap (samchon/ttsc#2900). The
// declarations hold the documentation for readers.
//
// In an entry, only the first line changes: it replaces `require` by the one of
// the pack. A build by the plain compiler rewrites the entries, so it leaves no
// entry that reads a pack older than its modules.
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
const TEXT = "lib/pack.txt";
const CONTENTS = "lib/contents.js";

/** Tells who patches the installed package which copy runs. */
const NOTICE = `// Generated. Do not patch this file. Patch the separate file of the module: it
// runs in place of its copy in lib/pack.txt.
`;

/**
 * Pack the built modules of `root` and point `entries` at the pack.
 *
 * @param {string} root Package directory.
 * @param {readonly string[]} entries Files to start from, below `root`.
 * @param {readonly string[]} companions Extra modules, below `root`.
 */
function pack(root, entries, companions) {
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

  const packs = [];
  const digests = {};
  const modules = fs
    .readdirSync(path.join(root, "lib"), { recursive: true })
    .map((file) => `lib/${file.split(path.sep).join("/")}`)
    .filter(
      (file) => file.endsWith(".js") && file !== PACK && file !== CONTENTS,
    )
    .sort();
  for (const file of [...modules, ...companions]) {
    const location = path.join(root, file);
    let source = fs.readFileSync(location, "utf8");
    if (!entries.includes(file)) {
      const link = /\n\/\/# sourceMappingURL=[^\n]*\n?$/.exec(source);
      const { code, requests } = strip(file, source.slice(0, link?.index));
      packs.push({ code, file, requests });
      // A companion is a file of the repository, not of the build.
      if (!companions.includes(file)) {
        source = code + (link?.[0] ?? "");
        fs.writeFileSync(location, source);
      }
    }
    digests[file] = crypto.createHash("sha256").update(source).digest("base64");
  }

  const texts = [];
  const ranges = {};
  let length = 0;
  const names = packs.map(({ file }) => file);
  for (const { code, file, requests } of packs) {
    const links = Buffer.from(JSON.stringify(linksOf(names, file, requests)));
    const text = Buffer.from(code);
    texts.push(links, text);
    ranges[file] = [
      length,
      length + links.length,
      (length += links.length + text.length),
    ];
  }

  const packed = Buffer.concat([
    Buffer.from(`${JSON.stringify(ranges)}\n`),
    ...texts,
  ]);
  const digest = crypto.createHash("sha256").update(packed).digest("base64");
  fs.writeFileSync(
    path.join(root, TEXT),
    Buffer.concat([packed, Buffer.from(digest)]),
  );
  const generate = (file, body, ...values) =>
    fs.writeFileSync(
      path.join(root, file),
      `"use strict";\n${NOTICE}module.exports = (${body.toString()})(${["require", "module", ...values].join(", ")});\n`,
    );
  generate(PACK, load, JSON.stringify(digest));
  generate(
    CONTENTS,
    contents,
    JSON.stringify(digests, null, 1),
    "Date.now",
    "process.env.TTSC_CACHE_DIR",
    `(${afterStart.toString()})`,
  );
}

/**
 * Run `task` once the event loop turns, or when the process exits before that:
 * a program may call `process.exit` while its modules still load. It is written
 * into `lib/contents.js` as text, so it uses only its arguments and globals.
 */
function afterStart(
  task,
  host = process,
  turn = setImmediate,
  cancel = clearImmediate,
) {
  const run = () => {
    cancel(turning);
    host.removeListener("exit", run);
    task();
  };
  const turning = turn(run);
  host.once("exit", run);
}

/**
 * Decide which packed module each written request of `file` names: its place in
 * `names`. A request that leaves the pack is left out. The order of the
 * candidates is the one of `locate` in the pack.
 */
function linksOf(names, file, requests) {
  const links = {};
  for (const request of requests) {
    if (!/^\.\.?\//.test(request)) continue;
    const key = path.posix.join(path.posix.dirname(file), request);
    const place = [key, `${key}.js`, `${key}/index.js`]
      .map((candidate) => names.indexOf(candidate))
      .find((index) => index !== -1);
    if (place !== undefined) links[request] = place;
  }
  return links;
}

/**
 * Remove every comment that has its lines to itself, keeping the line breaks.
 * The remaining code keeps its line and its column. Beside it stand the
 * requests that the source writes as `require("...")`.
 */
function strip(file, source) {
  const comments = [];
  const requests = new Set();
  let previous = [];
  acorn.parse(source, {
    allowReturnOutsideFunction: true,
    ecmaVersion: "latest",
    onComment: (_block, _text, start, end) => comments.push({ start, end }),
    onToken: (token) => {
      // The pack compiles a module without a dynamic import callback.
      if (
        token.type === acorn.tokTypes.parenL &&
        previous.at(-1)?.type === acorn.tokTypes._import &&
        previous.at(-2)?.type !== acorn.tokTypes.dot
      )
        throw new Error(`${file} uses import(), which the pack cannot serve.`);
      if (
        token.type === acorn.tokTypes.string &&
        previous.at(-1)?.type === acorn.tokTypes.parenL &&
        previous.at(-2)?.type === acorn.tokTypes.name &&
        previous.at(-2).value === "require"
      )
        requests.add(token.value);
      previous = [previous.at(-1), token];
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
  return { code: output + source.slice(position), requests };
}

/**
 * Body of the pack. It is written there as text, so it uses only its arguments.
 *
 * It returns a function that gives the `require` of one module file. That
 * `require` takes a packed module from the pack and leaves everything else to
 * Node. Each packed module is an ordinary `Module` in `require.cache` under its
 * real filename. A module already loaded from its file is therefore shared, and
 * a later load of the file finds the packed one.
 *
 * The first line of `lib/pack.txt` tells where the links of each module begin,
 * where its text begins and where that ends, in bytes behind that line. The
 * file is read once, so the places and the texts are of one version, also when
 * another one is installed under the running process. Its bytes stay outside
 * the heap of V8, which gets only the text of the modules that run.
 *
 * The links of a module tell which packed module each request in its text
 * names, by its place in the first line. Joining the paths of all of them on
 * every start took several MiB (samchon/ttsc#2896). Only a request that the
 * text does not hold, such as a computed one, is located while it runs.
 *
 * A thread takes the bytes its creator has: they are shared memory in the
 * environment data, which Node hands to every new thread (samchon/ttsc#2350).
 * Their name holds `digest`, the content this `lib/pack.js` was written with,
 * so a thread that starts after an update reads the file of its own version.
 *
 * During an update the file can still be the old one, or not be complete. It
 * therefore ends with the digest of its content, which an installer writes
 * last. Bytes without the expected end stay with the thread that read them.
 * Hashing them instead would cost every start more than one comparison.
 *
 * WARNING (samchon/ttsc#2483): the pack is a copy, so an edit of a separate
 * file by a patch tool or by hand did nothing. Each module therefore runs from
 * its separate file when `contents` finds another text there.
 */
function load(native, owner, digest) {
  const Module = native("node:module");
  const path = native("node:path");
  const vm = native("node:vm");
  const threads = native("node:worker_threads");
  const { edited } = native("./contents.js");
  const root = path.dirname(path.dirname(owner.filename)) + path.sep;

  /** Read the pack, and share a proven one with every thread started later. */
  const read = () => {
    const fs = native("node:fs");
    const file = fs.openSync(path.join(root, "lib", "pack.txt"), "r");
    try {
      const memory = new SharedArrayBuffer(fs.fstatSync(file).size);
      const bytes = Buffer.from(memory);
      let offset = 0;
      for (let count = -1; count !== 0; offset += count)
        count = fs.readSync(file, bytes, { offset });
      if (bytes.subarray(-digest.length).toString("latin1") === digest)
        threads.setEnvironmentData(name, memory);
      return memory;
    } finally {
      fs.closeSync(file);
    }
  };
  const name = `ttsc/pack:${digest}`;
  const packed = Buffer.from(threads.getEnvironmentData(name) ?? read());
  const line = packed.indexOf("\n");
  const ranges = JSON.parse(packed.toString("utf8", 0, line));
  const names = Object.keys(ranges);
  const texts = packed.subarray(line + 1);
  // Behind the load hooks of another preload, some Node releases give an
  // imported module a `require` without its cache.
  const cache = native.cache ?? Module.createRequire(owner.filename).cache;

  const filenames = {};
  /** Filename of a packed module, made once. */
  const filenameOf = (key) => (filenames[key] ??= path.join(root, key));

  /** The packed module that `request` names, if it names one. */
  const locate = (directory, request) => {
    if (typeof request !== "string") return undefined;
    if (!path.isAbsolute(request) && !/^\.\.?[\\/]/.test(request))
      return undefined;
    const file = path.resolve(directory, request);
    if (!file.startsWith(root)) return undefined;
    const key = file.slice(root.length).split(path.sep).join("/");
    for (const candidate of [key, `${key}.js`, `${key}/index.js`])
      if (Object.hasOwn(ranges, candidate)) return candidate;
    return undefined;
  };

  const evaluate = (key) => {
    const filename = filenameOf(key);
    const cached = cache[filename];
    if (cached !== undefined) return cached.exports;
    // Node loads the edited file, and what that file requires, from the disk.
    if (edited(key)) return native(filename);
    const module = new Module(filename, owner);
    module.filename = filename;
    module.paths = owner.paths;
    cache[filename] = module;
    const [links, text, end] = ranges[key];
    try {
      vm.compileFunction(
        texts.toString("utf8", text, end),
        ["exports", "require", "module", "__filename", "__dirname"],
        { filename },
      ).call(
        module.exports,
        module.exports,
        requireFrom(filename, JSON.parse(texts.toString("utf8", links, text))),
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

  /** The `require` of a module; an entry is not packed and has no links. */
  const requireFrom = (filename, links = {}) => {
    const directory = path.dirname(filename);
    let own;
    // A package name resolves alike from the whole package. A path does not,
    // and a resolve hook must see it as written, with its real parent.
    const outside = (request) =>
      /^\.\.?(?:[\\/]|$)/.test(request)
        ? (own ??= Module.createRequire(filename))
        : native;
    const require = (request) => {
      const packed = names[links[request]] ?? locate(directory, request);
      return packed === undefined
        ? outside(request)(request)
        : evaluate(packed);
    };
    require.resolve = (request, options) => {
      const packed =
        options === undefined ? locate(directory, request) : undefined;
      return packed === undefined
        ? outside(request).resolve(request, options)
        : filenameOf(packed);
    };
    require.resolve.paths = (request) =>
      outside(request).resolve.paths(request);
    require.cache = cache;
    require.extensions = native.extensions;
    require.main = native.main;
    return require;
  };
  return requireFrom;
}

/**
 * Body of `lib/contents.js`, written there as text like the pack.
 *
 * It answers from the content of the separate files alone. No mark of a patch
 * tool and no time tells an edit: tools leave no common mark, and they write
 * right behind the installer, often without changing the length of a file.
 *
 * WARNING (samchon/ttsc#2483): reading every file on every start would cost
 * what the pack saves. A content is therefore kept with the size, the
 * modification time and the change time of its file, and an unchanged file
 * costs one `stat`. A program cannot set the change time. A file changed within
 * the last two seconds could change again without moving it, so its content is
 * not kept. FAT and exFAT have no change time, which reads there as zero or
 * less, so nothing on them is kept either.
 *
 * The contents are kept in the `identities` part of the ttsc cache, whose
 * collection and `ttsc clean` then cover them: the absolute `TTSC_CACHE_DIR`,
 * or the default cache of the outermost `node_modules` that holds the package.
 * Where nothing can be written, each process reads the files it asks about.
 *
 * The first start reads the modules it runs and no others, into one buffer, and
 * keeps their contents once its event loop turns or it exits, which is what
 * `later` waits for (`afterStart`). A launcher starts the compiler before that,
 * so reading the rest would delay the compiler, and a buffer for each file
 * would stay beside its memory (samchon/ttsc#2898). A launcher and its program
 * start together and read different modules, so each adds to what the other
 * kept.
 *
 * Another version installed under a running process changes the separate files
 * too. That is no edit of the code that runs, so the process keeps its packed
 * modules: `edited` answers only while the installed `lib/contents.js` still
 * holds the digests of this one.
 *
 * `label` names every edit together, for whoever stores what this code made. An
 * added file runs only when an edited one loads it, so an unedited package
 * never looks for one, and the label of an edited package covers each.
 */
function contents(native, owner, digests, now, configured, later) {
  const fs = native("node:fs");
  const path = native("node:path");
  const root = path.dirname(path.dirname(owner.filename));
  const hash = () => native("node:crypto").createHash("sha256");

  const parts = root.split(path.sep);
  const outermost = parts.indexOf("node_modules");
  const modules =
    outermost === -1
      ? path.join(root, "node_modules")
      : parts.slice(0, outermost + 1).join(path.sep);
  const cache = configured || path.join(modules, ".cache", "ttsc");
  const identities = path.join(cache, "identities");
  const name = path.relative(modules, root).replace(/[^\w.@+-]/g, "_");
  const rootHash = hash().update(root).digest("hex").slice(0, 16);
  const suffix = name.slice(-96);
  const record = path.join(
    identities,
    `package.${suffix ? `${suffix}.` : ""}${rootHash}.json`,
  );
  const keepable = path.isAbsolute(cache);

  let kept;
  const keptFiles = () => {
    if (!keepable) return {};
    try {
      const read = JSON.parse(fs.readFileSync(record, "utf8"));
      return read.root === root ? { ...read.files } : {};
    } catch {
      return {};
    }
  };
  let unkept = false;
  let waiting = false;
  /** Keep the contents read until then, in one write. */
  const keepLater = () => {
    if (!unkept || !keepable || waiting) return;
    waiting = true;
    later(() => {
      waiting = false;
      keep();
    });
  };
  const keep = () => {
    if (!unkept || !keepable) return;
    unkept = false;
    // Creates no parent of its own, and follows no link below `node_modules`.
    const directory = (location) => {
      try {
        fs.mkdirSync(location);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      if (!fs.lstatSync(location).isDirectory())
        throw new Error(`${location} is no directory.`);
    };
    const staged = `${record}.${process.pid}-${Math.random()}.tmp`;
    try {
      if (!configured) {
        directory(path.dirname(cache));
        directory(cache);
        // The mark by which `SourceBuildCacheLayout` knows a default cache.
        try {
          fs.writeFileSync(path.join(cache, ".workspace-root"), "1\n", {
            flag: "wx",
          });
        } catch (error) {
          if (error.code !== "EEXIST") throw error;
        }
      }
      directory(identities);
      const files = { ...keptFiles(), ...kept };
      fs.writeFileSync(staged, JSON.stringify({ root, files }), { flag: "wx" });
      fs.renameSync(staged, record);
    } catch {
      // The next process reads the files again.
      try {
        fs.rmSync(staged, { force: true });
      } catch {}
    }
  };

  let buffer;
  /**
   * Digest of a file that had `size` bytes. No read only finds its end: text
   * added since then moves the stamp, and the next process reads it.
   */
  const digestFile = (file, size) => {
    buffer ??= Buffer.allocUnsafe(64 * 1024);
    const content = hash();
    const opened = fs.openSync(file, "r");
    try {
      for (let rest = size; rest > 0; ) {
        const count = fs.readSync(opened, buffer, 0, buffer.length, null);
        if (count === 0) break;
        content.update(buffer.subarray(0, count));
        rest -= count;
      }
      return content.digest("base64");
    } finally {
      fs.closeSync(opened);
    }
  };

  const known = new Map();
  const stampOf = (stat) =>
    `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  /** Digest of a separate file; undefined for one that is gone or not a file. */
  const digestOf = (key) => {
    if (known.has(key)) return known.get(key);
    const file = path.join(root, key);
    const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    let digest;
    if (stat !== undefined && stat.isFile()) {
      const stamp = stampOf(stat);
      kept ??= keptFiles();
      if (kept[key]?.[0] === stamp) digest = kept[key][1];
      else {
        digest = digestFile(file, Number(stat.size));
        const ctimeMs =
          Number(stat.ctimeNs / 1_000_000_000n) * 1_000 +
          Number(stat.ctimeNs % 1_000_000_000n) / 1_000_000;
        if (stat.ctimeNs > 0n && now() - ctimeMs > 2_000) {
          kept[key] = [stamp, digest];
          unkept = true;
        }
      }
    }
    known.set(key, digest);
    return digest;
  };
  const isEdited = (key) => ![undefined, digests[key]].includes(digestOf(key));
  let expectedDigests;
  let installedStamp;
  let installedAnswer = false;
  /** Whether the package on the disk is still the one this process runs. */
  const installed = () => {
    try {
      const stat = fs.statSync(owner.filename, {
        bigint: true,
        throwIfNoEntry: false,
      });
      if (stat === undefined || !stat.isFile()) {
        installedStamp = undefined;
        installedAnswer = false;
        return false;
      }
      const stamp = stampOf(stat);
      if (installedStamp === stamp) return installedAnswer;
      expectedDigests ??= JSON.stringify(digests, null, 1);
      installedAnswer = fs
        .readFileSync(owner.filename, "utf8")
        .includes(expectedDigests);
      installedStamp = stamp;
      return installedAnswer;
    } catch {
      installedStamp = undefined;
      installedAnswer = false;
      return false;
    }
  };
  const edits = () => {
    const keys = Object.keys(digests).filter(isEdited);
    keep();
    return keys;
  };
  /** Files that a module can load and that did not exist when it was packed. */
  const additions = () =>
    ["driver", "internal", "lib"]
      .filter((folder) => fs.existsSync(path.join(root, folder)))
      .flatMap((folder) =>
        fs
          .readdirSync(path.join(root, folder), { recursive: true })
          .map((file) => `${folder}/${file.split(path.sep).join("/")}`),
      )
      .filter(
        (key) =>
          /\.(?:[cm]?js|json)$/.test(key) &&
          !["lib/contents.js", "lib/pack.js"].includes(key) &&
          !Object.hasOwn(digests, key),
      )
      .sort();

  return {
    /** Whether a separate file of this version lost the packed text. */
    edited: (key) => {
      const answer = isEdited(key) && installed();
      keepLater();
      return answer;
    },
    /** Digest of all edits together; undefined without one. */
    label: () => {
      const keys = edits();
      if (keys.length === 0) return undefined;
      const all = hash();
      for (const key of [...keys, ...additions()])
        all.update(`${key}\0${digestOf(key)}\0`);
      keep();
      return all.digest("hex");
    },
  };
}

module.exports = { ENTRIES, afterStart, contents, load, pack };

if (require.main === module)
  pack(path.resolve(__dirname, ".."), ENTRIES, COMPANIONS);
