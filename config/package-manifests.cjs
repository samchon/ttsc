/**
 * Tells what is wrong in the `package.json` of a published package.
 *
 * The answer comes from the manifest, the sources beside it and what the build
 * makes of them, so it needs no build. `config/build.mjs` asks before it
 * builds: a wrong field would otherwise show in the packed installation of E2E,
 * or in nothing (samchon/ttsc#2891).
 */
const fs = require("node:fs");
const path = require("node:path");

const { ENTRIES } = require("../packages/ttsc/build/pack.cjs");
// The JavaScript API of TypeScript 6, which this package pins.
const ts = require("typescript");

/** Files that stay in the repository, in every package. */
const KEPT = ["evidence.config.json", "tsconfig.json"];

/** The entry of `files` that keeps Go tests out of a package. */
const NO_GO_TESTS = "!**/*_test.go";

/**
 * What the manifest and the compiler output do not tell. A path that ends with
 * a slash covers the whole folder.
 *
 * - `kept`: files that stay in the repository.
 * - `reached`: sources that something loads by path, so that no source of the
 *   package imports them.
 * - `released`: entries that no package here imports any more. An installed
 *   sibling of an earlier release does, and accepts this version of the package.
 *   An entry can go once no released sibling accepts the version without it.
 * - `inert`: sources whose top-level statements only complete their own state. A
 *   program that uses nothing of them loses nothing without them.
 * - `writes`: files the build writes besides the compiler output.
 */
const PACKAGES = {
  ttsc: {
    kept: [".gitignore", "build/", "scripts/", "test/", "testdata/"],
    inert: ["src/launcher/internal/runtime/CommonJsRuntimeSource.ts"],
    reached: [
      // Processes and threads. A consumer starts the other entries by their
      // names in "bin" and "exports", which have to stay there.
      ...ENTRIES.filter((file) => file.includes("/internal/")).map((file) =>
        file.replace(/^lib(.*)\.js$/, "src$1.ts"),
      ),
      // `scripts/gen-flags.mts`.
      "src/flags/buildGoAllowList.ts",
      // E2E cases about the plugin cache.
      "src/plugin/internal/source/resolvePluginCacheRoot.ts",
    ],
    // `@ttsc/graph` 0.41.2, which accepts every later 0.41 (samchon/ttsc#3915).
    released: ["./internal/termination-signals"],
    writes: ["README.md", "lib/contents.js", "lib/pack.js", "lib/pack.txt"],
  },
  "@ttsc/banner": { kept: ["test/"] },
  "@ttsc/evidence": {
    kept: ["AGENTS.md", "go.mod", "go.sum", "src/"],
    // `native/bridge.cjs`.
    reached: [
      "src/internal/loadPrismaModels.ts",
      "src/internal/loadSwaggerOperations.ts",
    ],
  },
  "@ttsc/factory": { kept: ["rollup.config.mjs"] },
  "@ttsc/graph": { kept: ["build/"], writes: ["lib/viewer/"] },
  "@ttsc/lint": { kept: ["go.sum", "test/", "tools/"] },
  "@ttsc/metro": {
    kept: ["rollup.config.mjs"],
    // Metro's transform worker.
    reached: ["src/worker.ts"],
  },
  "@ttsc/paths": { kept: ["go.sum", "test/"] },
  "@ttsc/strip": { kept: ["go.sum", "test/"] },
  "@ttsc/unplugin": {
    kept: [".gitignore", "rollup.config.mjs", "scripts/", "test/"],
    inert: ["src/core/turbopack/turbopack.ts"],
    reached: [
      // A consumer whose resolver knows no "exports".
      "src/core/options.ts",
      // Webpack's loader runner.
      "src/core/webpack/restoreTtscSourceMapLoader.ts",
    ],
  },
  "@ttsc/vscode": {
    kept: [".vscodeignore", "build/", "src/"],
    // The bundler of the extension.
    reached: ["src/extension.ts"],
    writes: ["dist/", "lib/extension.js"],
  },
  "@ttsc/wasm": {
    kept: [".gitignore", "test/", "ttsc-wasm"],
    writes: ["dist/", "shim-vendor/"],
  },
};

/** Top-level statements that only declare. Any other one acts on import. */
const DECLARATIONS = new Set([
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.EmptyStatement,
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.ExportAssignment,
  ts.SyntaxKind.ExportDeclaration,
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.ImportEqualsDeclaration,
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.ModuleDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.VariableStatement,
]);

/**
 * Read every published package below `directory`, once.
 *
 * Each answer holds the `folder` and the `name` of the package, its `manifest`,
 * and `faults`. That function names each wrong field of the manifest, or of a
 * changed one.
 *
 * @param {string} directory Folder that holds one folder per package.
 */
function readPackages(directory) {
  const packages = fs
    .readdirSync(directory)
    .map((entry) => path.join(directory, entry))
    .filter((root) => fs.existsSync(path.join(root, "package.json")))
    .map(readPackage)
    .filter(({ manifest }) => manifest.private !== true);

  // The subpaths that the packages import from each other.
  const consumed = new Map();
  for (const { modules } of packages)
    for (const { imports } of modules.values())
      for (const specifier of imports) {
        const [, name, subpath = ""] =
          /^(ttsc|@ttsc\/[^/]+)(\/.+)?$/.exec(specifier) ?? [];
        if (name === undefined) continue;
        if (!consumed.has(name)) consumed.set(name, new Set());
        consumed.get(name).add(`.${subpath}`);
      }

  return packages.map((read) => ({
    faults: (manifest = read.manifest) =>
      findFaults(manifest, read, [
        ...(consumed.get(read.manifest.name) ?? []),
        ...read.released,
      ]),
    folder: read.folder,
    manifest: read.manifest,
    name: read.manifest.name,
  }));
}

/** Read a package: its files, and what the build makes of its modules. */
function readPackage(root) {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  // A package for one system holds programs, and that of ttsc a Go SDK.
  const native = manifest.os !== undefined;
  const {
    inert = [],
    kept = [],
    reached = [],
    released = [],
    writes = native ? ["bin/"] : [],
  } = PACKAGES[manifest.name] ?? {};
  const sources = new Set(
    listFiles(root).filter((file) => !covers(["lib/", ...writes], file)),
  );
  return {
    folder: path.basename(root),
    inert,
    kept: [...KEPT, ...kept],
    manifest,
    modules: readModules(root, manifest, sources),
    reached,
    released,
    sdk: native && !manifest.name.startsWith("@ttsc/graph-"),
    sources,
    writes,
  };
}

/** Every file of the repository below `root`, by its slashed relative path. */
function listFiles(root, folder = "") {
  return fs
    .readdirSync(path.join(root, folder), { withFileTypes: true })
    .flatMap((entry) => {
      const file = folder + entry.name;
      if (entry.isDirectory())
        return entry.name === "node_modules" || entry.name.startsWith(".")
          ? []
          : listFiles(root, `${file}/`);
      return /^(?:go\.work(?:\.sum)?|\.tmp-.*|.*\.(?:log|tgz|tsbuildinfo))$/.test(
        entry.name,
      )
        ? []
        : [file];
    });
}

/**
 * Read the modules that the compiler of a package compiles.
 *
 * Each has its `imports`, whether it `acts` on import, the `runtime` files and
 * the `types` files that the build writes for it.
 */
function readModules(root, manifest, sources) {
  const modules = new Map();
  const project = path.join(root, "tsconfig.json");
  if (!fs.existsSync(project)) return modules;
  const { config } = ts.readConfigFile(project, ts.sys.readFile);
  const build = manifest.scripts?.build ?? "";
  const emits = !build.includes("tsc --noEmit");
  const runtime = [".js", ...(build.includes("rollup -c") ? [".mjs"] : [])];
  const types = [
    ".d.ts",
    ...(build.includes("emit-dual-declarations") ? [".d.mts", ".d.cts"] : []),
  ];
  const excluded = (config.exclude ?? []).map((folder) => `${folder}/`);
  for (const file of sources) {
    if (!/^src\/.*\.tsx?$/.test(file) || file.endsWith(".d.ts")) continue;
    if (covers(excluded, file)) continue;
    const text = fs.readFileSync(path.join(root, file), "utf8");
    const stem = path.posix
      .relative(config.compilerOptions.rootDir, file)
      .replace(/\.tsx?$/, "");
    const outputs = (extensions) =>
      emits ? extensions.map((extension) => `lib/${stem}${extension}`) : [];
    modules.set(file, {
      acts: manifest.sideEffects !== undefined && actsOnImport(file, text),
      imports: ts
        .preProcessFile(text, true, true)
        .importedFiles.map(({ fileName }) => fileName),
      runtime: outputs(runtime),
      types: outputs(types),
    });
  }
  return modules;
}

/** Whether a module does more than declare when a program imports it. */
function actsOnImport(file, text) {
  return ts
    .createSourceFile(file, text, ts.ScriptTarget.ESNext)
    .statements.some((statement) => {
      if (ts.isImportDeclaration(statement))
        return statement.importClause === undefined;
      if (ts.isExpressionStatement(statement))
        return !ts.isStringLiteral(statement.expression);
      return !DECLARATIONS.has(statement.kind);
    });
}

/** Name every wrong field of `manifest`, as `package: field: reason`. */
function findFaults(manifest, read, consumed) {
  const { inert, kept, modules, reached, sdk, sources, writes } = read;
  const faults = new Set();
  const report = (field, reason) =>
    faults.add(`${manifest.name}: ${field}: ${reason}`);

  const published = { ...manifest, ...manifest.publishConfig };
  const owners = new Map();
  for (const [file, { runtime, types }] of modules)
    for (const output of [file, ...runtime, ...types]) owners.set(output, file);
  const exists = (file) =>
    owners.has(file) || sources.has(file) || covers(writes, file);
  const missing = (file) =>
    `names ${file}, which is no source and no build output`;
  const ships = createShipping(manifest.files ?? []);

  // 1. Every path has a file, and an installed package holds it.
  for (const form of [manifest, published])
    for (const field of [
      "main",
      "module",
      "types",
      "bin",
      "exports",
      "executableFiles",
      "icon",
    ])
      for (const file of leaves(form[field]))
        if (!exists(file)) report(field, missing(file));
        else if (form === published && !ships(file))
          report(field, `names ${file}, which "files" does not ship`);

  // 2. A file ships, or it is one that stays in the repository.
  const everything = [
    ...sources,
    ...[...modules.values()].flatMap((m) => [...m.runtime, ...m.types]),
    ...writes,
  ];
  for (const entry of manifest.files ?? [])
    if (
      entry !== NO_GO_TESTS &&
      !everything.some((file) => toPattern(entry).test(file))
    )
      report("files", missing(entry));
  const shipped = new Set(everything.filter(ships).flatMap(folders));
  for (const file of everything) {
    const stays = covers(kept, file) || file.endsWith("_test.go");
    if (ships(file) && stays)
      report("files", `ships ${file}, which stays in the repository`);
    else if (!ships(file) && !stays) {
      // The outermost folder that ships nothing stands for all of its files.
      const lost = folders(file).find((folder) => !shipped.has(folder));
      report("files", `ships no ${lost ?? file}`);
    }
  }
  if (
    (sdk || [...sources].some((f) => f.endsWith(".go") && ships(f))) &&
    !manifest.files?.includes(NO_GO_TESTS)
  )
    report("files", `lacks ${NO_GO_TESTS} in a package with Go sources`);

  // 3. Each entry is exported, in every format the build writes for it.
  const maps = [manifest.exports, published.exports].filter(Boolean);
  const targets = new Set(leaves(maps));
  const exported = new Set([...targets].map((file) => owners.get(file)));
  for (const map of maps)
    for (const subpath of new Set([
      ".",
      "./package.json",
      ...consumed,
      ...maps.flatMap(Object.keys),
    ]))
      if (!Object.hasOwn(map, subpath)) report("exports", `lacks ${subpath}`);
  for (const [subpath, target] of Object.entries(published.exports ?? {})) {
    const files = leaves(target);
    const owner = modules.get(owners.get(files[0]));
    for (const file of [...(owner?.runtime ?? []), ...(owner?.types ?? [])])
      if (!files.includes(file)) report("exports", `${subpath} lacks ${file}`);
  }
  const started = new Set([
    ...leaves(manifest.bin).map((file) => owners.get(file)),
    ...reached,
  ]);
  const known = new Set([...exported, ...started, ...findImported(modules)]);
  for (const file of modules.keys())
    if (!known.has(file))
      report("exports", `lacks ${file}, which nothing else reaches`);

  // 4. A resolver without "exports" finds the same declarations.
  if (manifest.typesVersions !== undefined)
    for (const [subpath, target] of Object.entries(published.exports ?? {})) {
      const request =
        subpath === "." ? leaves(published.types)[0] : subpath.slice(2);
      const file = mapTypes(manifest.typesVersions, request);
      const files = leaves(target);
      if (![file, `${file}.d.ts`].some((found) => files.includes(found)))
        report("typesVersions", `leads ${subpath} to ${file}`);
    }

  // 5. A bundler keeps each module that acts, and looks for none that is gone.
  if (manifest.sideEffects !== undefined) {
    const named = new Set(leaves(manifest.sideEffects));
    for (const file of named)
      if (!exists(file)) report("sideEffects", missing(file));
    for (const [file, { acts, runtime }] of modules) {
      // What is only started by its path or as a program, no bundler can drop.
      if (!acts || inert.includes(file)) continue;
      if (started.has(file) && !exported.has(file)) continue;
      for (const output of [file, ...runtime])
        if (!named.has(output) && (output !== file || targets.has(file)))
          report("sideEffects", `lacks ${output}, which acts on import`);
    }
  }
  return [...faults];
}

/** The modules that another module of the package imports. */
function findImported(modules) {
  const imported = new Set();
  for (const [file, { imports }] of modules)
    for (const specifier of imports) {
      if (!specifier.startsWith(".")) continue;
      const base = path.posix
        .join(path.posix.dirname(file), specifier)
        .replace(/\.[jt]sx?$/, "");
      for (const ending of [".ts", ".tsx", "/index.ts", "/index.tsx"])
        if (modules.has(base + ending)) imported.add(base + ending);
    }
  return imported;
}

/** The paths below a field, as relative paths without their `./`. */
function leaves(value) {
  if (typeof value === "string") return [path.posix.normalize(value)];
  return typeof value === "object" && value !== null
    ? Object.values(value).flatMap(leaves)
    : [];
}

/** Whether `file` is one of `paths`, or lies in one that ends with a slash. */
function covers(paths, file) {
  return paths.some(
    (entry) =>
      entry === file || (entry.endsWith("/") && file.startsWith(entry)),
  );
}

/** The folders that hold `file`, the outermost one first. */
function folders(file) {
  return [...file.matchAll(/\//g)].map(({ index }) => file.slice(0, index + 1));
}

/** The paths that one entry of `files` covers. */
function toPattern(entry) {
  const body = entry
    .replace(/^!/, "")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\/|\*/g, (glob) => (glob === "*" ? "[^/]*" : "(?:.*/)?"));
  return new RegExp(`^${body}(?:/|$)`);
}

/** Tell which files `files` ships. npm adds `package.json` by itself. */
function createShipping(files) {
  const included = files.filter((e) => !e.startsWith("!")).map(toPattern);
  const excluded = files.filter((e) => e.startsWith("!")).map(toPattern);
  return (file) =>
    file === "package.json" ||
    (included.some((pattern) => pattern.test(file)) &&
      !excluded.some((pattern) => pattern.test(file)));
}

/** Where `typesVersions` leads a request, as TypeScript matches its patterns. */
function mapTypes(typesVersions, request) {
  const paths = typesVersions["*"] ?? {};
  if (paths[request] !== undefined) return paths[request][0];
  const [best] = Object.keys(paths)
    .filter((pattern) => {
      const [prefix, suffix] = pattern.split("*");
      return (
        suffix !== undefined &&
        request.startsWith(prefix) &&
        request.endsWith(suffix)
      );
    })
    .sort((left, right) => right.indexOf("*") - left.indexOf("*"));
  if (best === undefined) return request;
  const [prefix, suffix] = best.split("*");
  return paths[best][0].replace(
    "*",
    request.slice(prefix.length, request.length - suffix.length),
  );
}

/**
 * Tell what a publish script does wrong, as `package: reason`.
 *
 * It has to publish each package once, and after every other one that an
 * installation of it resolves. A package published before its `ttsc` peer
 * cannot be installed until the script reaches `ttsc`, and stays broken if a
 * later command fails.
 *
 * @param {string} script Commands joined by `&&`, each with pnpm filters that
 *   name a package or a `./packages/` pattern.
 * @param {{ folder: string; manifest: object }[]} packages Every published
 *   package.
 */
function findPublishFaults(script, packages) {
  const selects = (filter, { folder, manifest }) =>
    filter.startsWith("./")
      ? path.posix.matchesGlob(`packages/${folder}`, filter.slice(2))
      : filter === manifest.name;
  const commands = script.split(" && ").map((command) => {
    const filters = [...command.matchAll(/--filter[= ](\S+)/g)].map(
      ([, filter]) => filter,
    );
    return {
      names: packages
        .filter(
          (published) =>
            filters.some((filter) => selects(filter, published)) &&
            !filters.some(
              (filter) =>
                filter.startsWith("!") && selects(filter.slice(1), published),
            ),
        )
        .map(({ manifest }) => manifest.name),
      recursive: command.includes(" -r publish "),
    };
  });
  const faults = [];
  for (const { manifest } of packages) {
    const { name } = manifest;
    const own = commands.findIndex(({ names }) => names.includes(name));
    const times = commands.filter(({ names }) => names.includes(name)).length;
    if (times !== 1) {
      faults.push(`${name}: published ${times} times`);
      continue;
    }
    // pnpm sorts the packages of one recursive command by these entries.
    const sorted = {
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.optionalDependencies,
    };
    for (const dependency of Object.keys({
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
      ...manifest.peerDependencies,
    })) {
      const required = commands.findIndex(({ names }) =>
        names.includes(dependency),
      );
      if (
        required > own ||
        (required === own &&
          !(commands[own].recursive && Object.hasOwn(sorted, dependency)))
      )
        faults.push(`${name}: not published after ${dependency}`);
    }
  }
  return faults;
}

module.exports = { findPublishFaults, readPackages };
