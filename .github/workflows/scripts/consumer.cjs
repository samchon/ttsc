// Points an upstream consumer workspace (typia, nestia, automovie) at the
// tarballs built from this checkout, and optionally binds their Go modules to
// the checkout. `--package=<name>` adds a packed package beyond the default
// three, under the file name `pnpm pack --out %s.tgz` gives it.
const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const { compilerPackages, consumerTarball } = require("./consumer-tarballs.cjs");

const producerRoot = path.resolve(__dirname, "../../..");
const YAML = createRequire(path.join(producerRoot, "packages/evidence/package.json"))("yaml");
const [consumerArgument, ...rest] = process.argv.slice(2);
const goModules = rest.filter((argument) => argument.startsWith("--go=")).map((argument) => argument.slice(5));
const packages = rest.filter((argument) => argument.startsWith("--package=")).map((argument) => argument.slice(10));
const consumer = path.resolve(consumerArgument);
const artifacts = Object.fromEntries(
  [...compilerPackages, "@ttsc/unplugin", ...packages].map((name) => [
    name,
    consumerTarball(name),
  ]),
);
const relative = (to) => path.relative(consumer, to).split(path.sep).join("/");

const workspaceFile = path.join(consumer, "pnpm-workspace.yaml");
const workspace = YAML.parse(fs.readFileSync(workspaceFile, "utf8"));
const overrides = {
  // Test the packed compiler with the same TypeScript version as its build.
  typescript: require(path.join(producerRoot, "node_modules/typescript/package.json")).version,
  ...Object.fromEntries(
    Object.entries(artifacts).map(([name, file]) => [name, `file:${relative(file)}`]),
  ),
};
workspace.overrides = { ...workspace.overrides, ...overrides };
fs.writeFileSync(workspaceFile, YAML.stringify(workspace));

// The consumer's own catalog entries for every package overridden above. An
// override leaves no importer on such an entry, so pnpm drops it from the
// lockfile's `catalogs`, and tooling that reads the declared versions there
// (nestia's migrate bundler) falls back to a template's stale pins.
const lockFile = path.join(consumer, "pnpm-lock.yaml");
const declaredCatalogs = {};
// A pnpm 11+ lockfile starts with a separate document for the package manager
// itself, so every document is read.
if (fs.existsSync(lockFile))
  for (const document of YAML.parseAllDocuments(fs.readFileSync(lockFile, "utf8")))
    for (const [catalog, entries] of Object.entries(document.toJS()?.catalogs ?? {}))
      for (const name of Object.keys(overrides))
        if (entries[name]) (declaredCatalogs[catalog] ??= {})[name] = entries[name];

// pnpm's installation hook binds dependency and peer edges to the same
// candidate; a peer with the candidate's version otherwise selects registry code.
// Its lockfile hook restores the declared catalog entries the overrides removed.
fs.writeFileSync(
  path.join(consumer, ".pnpmfile.cjs"),
  `const artifacts = ${JSON.stringify(
    Object.fromEntries(
      Object.entries(artifacts).map(([name, file]) => [name, `file:${file.split(path.sep).join("/")}`]),
    ),
  )};
const declaredCatalogs = ${JSON.stringify(declaredCatalogs)};
module.exports = {
  hooks: {
    afterAllResolved(lockfile) {
      for (const [catalog, entries] of Object.entries(declaredCatalogs)) {
        const resolved = ((lockfile.catalogs ??= {})[catalog] ??= {});
        for (const [name, entry] of Object.entries(entries)) resolved[name] ??= entry;
      }
      return lockfile;
    },
    readPackage(pkg) {
      for (const [name, candidate] of Object.entries(artifacts)) {
        for (const field of ["dependencies", "devDependencies", "optionalDependencies"])
          if (pkg[field]?.[name]) pkg[field][name] = candidate;
        if (pkg.peerDependencies?.[name]) {
          (pkg.dependencies ??= {})[name] = candidate;
          delete pkg.peerDependencies[name];
          if (pkg.peerDependenciesMeta) delete pkg.peerDependenciesMeta[name];
        }
      }
      return pkg;
    },
  },
};
`,
);

// Binds the consumer's Go modules (`--go=<dir>`) to this checkout's driver and
// every local module its go.mod replaces (the legacy shims and the compiler
// bridges they require), so their Go tests compile against the candidate rather
// than a release. A workspace ignores the replacements of a replaced module, so
// the driver's own list is copied whole.
if (goModules.length) {
  const driver = path.join(producerRoot, "packages", "ttsc");
  const manifest = JSON.parse(cp.execFileSync("go", ["mod", "edit", "-json"], { cwd: driver, encoding: "utf8" }));
  const replace = [
    `\t${manifest.Module.Path} => ${JSON.stringify(driver)}`,
    ...(manifest.Replace ?? [])
      .filter((entry) => entry.New.Version === undefined)
      .map((entry) => `\t${entry.Old.Path} => ${JSON.stringify(path.resolve(driver, entry.New.Path))}`),
  ];
  const use = goModules.map((module) => `\t${JSON.stringify(path.resolve(module))}`);
  const work = path.join(consumer, "go.work");
  fs.writeFileSync(work, ["use (", ...use, ")", "replace (", ...replace, ")", ""].join("\n"));
  // Raises the go directive to what every listed module requires.
  cp.execFileSync("go", ["work", "use"], { cwd: consumer, env: { ...process.env, GOWORK: work }, stdio: "inherit" });
}
