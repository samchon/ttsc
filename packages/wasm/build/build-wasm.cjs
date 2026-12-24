// Build the base `ttsc.wasm` and stage the matching `wasm_exec.js`.
//
// Usage: node build/build-wasm.cjs [--force]
//
// The cache records a content identity for every effective Go dependency,
// module manifest, build flag, toolchain bridge, and published shim artifact.
// It never accepts a partially staged publication directory as a cache hit.

const cp = require("child_process");
const fs = require("fs");
const path = require("path");

const { createGoBuildCache } = require("./go-build-cache.cjs");

const packageRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(packageRoot, "..", "..");
const ttscDir = path.join(repoRoot, "packages", "ttsc");
const shimSrc = path.join(ttscDir, "shim");
const vendorDir = path.join(packageRoot, "shim-vendor");
const vendorShimDir = path.join(vendorDir, "shim");
const outDir = path.join(packageRoot, "dist");
const wasmOut = path.join(outDir, "ttsc.wasm");
const wasmExecOut = path.join(outDir, "wasm_exec.js");
const goModPath = path.join(packageRoot, "go.mod");
const publishedGoModOut = path.join(outDir, "go.mod");
const cachePath = path.join(outDir, ".ttsc-wasm-build.json");
const hostPackage = "github.com/samchon/ttsc/packages/wasm/host";

// Read a git fact, or undefined outside a checkout (a published tarball build).
function gitFact(args) {
  try {
    return cp
      .execFileSync("git", args, {
        cwd: repoRoot,
        encoding: "utf8",
        windowsHide: true,
      })
      .trim();
  } catch {
    return undefined;
  }
}

// The build metadata `api.version()` answers with.
//
// Without these the published binary reports the compile-time defaults
// (`0.0.0-dev` / `dev` / `unknown`), so the one API whose purpose is to
// identify which wasm is running identifies nothing — and the documentation
// tells consumers to copy the base artifact verbatim, so that is the binary
// almost everyone deploys.
//
// `date` is the commit's date rather than the build's. The native platform
// script stamps build time, but this build is content-cached: a value that
// changes every run would be a build flag that never repeats, so the cache
// could never hit. A commit date identifies the artifact just as well and keeps
// the build reproducible.
//
// `fact` answers one git query, or undefined when git cannot.
function buildStamp(fact = gitFact) {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"),
  );
  return {
    version: manifest.version ?? "0.0.0-dev",
    commit: fact(["rev-parse", "--short=12", "HEAD"]) ?? "unknown",
    date: fact(["show", "-s", "--format=%cI", "HEAD"]) ?? "unknown",
  };
}

// The Go command that links one stamp into the artifact.
function createBuildArguments(stamp) {
  return [
    "go",
    "build",
    "-trimpath",
    "-ldflags",
    [
      "-s -w",
      `-X ${hostPackage}.version=${stamp.version}`,
      `-X ${hostPackage}.commit=${stamp.commit}`,
      `-X ${hostPackage}.date=${stamp.date}`,
    ].join(" "),
    "-o",
    wasmOut,
    "./cmd/ttsc-wasm",
  ];
}

// Fail unless the artifact holds every linked value. The Go linker ignores an
// assignment to a variable that does not exist, so a renamed one would publish
// a binary that reports the defaults.
//
// A value counts only where it ends: Go's own build record holds the full
// commit, which starts with the short one.
function assertStamped(artifact, stamp) {
  for (const [name, value] of Object.entries(stamp)) {
    let at = artifact.indexOf(value);
    while (at !== -1 && isWordByte(artifact[at + Buffer.byteLength(value)]))
      at = artifact.indexOf(value, at + 1);
    if (at === -1)
      throw new Error(
        `build/build-wasm.cjs: ${hostPackage}.${name}=${value} was not linked`,
      );
  }
}

function isWordByte(byte) {
  return byte !== undefined && /[0-9A-Za-z]/.test(String.fromCharCode(byte));
}

const buildEnvironment = { GOOS: "js", GOARCH: "wasm" };

function locateWasmExec() {
  let goroot;
  try {
    goroot =
      process.env.GOROOT ??
      cp.execFileSync("go", ["env", "GOROOT"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
  // Go 1.24+ ships wasm_exec.js under lib/wasm/. Older releases kept it
  // under misc/wasm/. Try both so the build works across Go installs.
  for (const candidate of [
    path.join(goroot, "lib", "wasm", "wasm_exec.js"),
    path.join(goroot, "misc", "wasm", "wasm_exec.js"),
  ]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function createCacheOptions({ buildArguments, force, wasmExecSrc }) {
  return {
    artifactPaths: [wasmOut, wasmExecOut, publishedGoModOut, vendorShimDir],
    buildArguments,
    cachePath,
    cwd: packageRoot,
    dependencyPackages: ["./cmd/ttsc-wasm"],
    environment: buildEnvironment,
    extraFiles: [__filename, goModPath, wasmExecSrc],
    force,
    inputDirectories: [shimSrc],
  };
}

function buildWasm(buildArguments) {
  console.log(`build/build-wasm.cjs: building ${wasmOut}`);
  cp.execFileSync("go", buildArguments.slice(1), {
    cwd: packageRoot,
    env: { ...process.env, ...buildEnvironment },
    stdio: "inherit",
  });
}

// Mirror packages/ttsc/shim/* into packages/wasm/shim-vendor/shim/* so the
// published @ttsc/wasm tarball is self-contained: consumers extending the
// wasm binary against the @ttsc/wasm Go module no longer need a sibling
// `packages/ttsc/shim/` working tree. The vendored copy is a build artifact:
// `shim-vendor/` is git-ignored and regenerated by every uncached build, and
// its files are snapshotted with the cache artifacts, so an interrupted or
// edited copy is rebuilt. The working-tree `go.mod` still points at `../ttsc/shim/*` for
// local dev; the published `go.mod` is rewritten into `dist/go.mod` and
// swapped in via prepack/postpack.
function vendorShim() {
  if (!fs.existsSync(shimSrc)) {
    throw new Error(
      `build/build-wasm.cjs: shim source missing at ${shimSrc}; run from a full repo checkout`,
    );
  }
  fs.rmSync(vendorShimDir, { recursive: true, force: true });
  fs.mkdirSync(vendorShimDir, { recursive: true });
  copyTree(shimSrc, vendorShimDir);
  console.log(
    `build/build-wasm.cjs: vendored shim/* -> ${path.relative(packageRoot, vendorShimDir)}`,
  );
}

function copyTree(src, dst) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    const base = path.basename(src);
    if (base === "node_modules" || base === ".git") return;
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyTree(path.join(src, entry), path.join(dst, entry));
    }
  } else if (stat.isFile()) {
    fs.copyFileSync(src, dst);
  }
}

// Rewrite go.mod so the published copy points at ./shim-vendor/shim/* instead
// of ../ttsc/shim/*. The ../ttsc consumer-module replacement is intentionally
// removed: consumers compiling their own wasm binary supply it themselves.
function rewritePublishedGoMod() {
  const lines = fs.readFileSync(goModPath, "utf8").split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (
      /^github\.com\/samchon\/ttsc\/packages\/ttsc\s+=>\s+\.\.\/ttsc\b/.test(
        trimmed,
      )
    ) {
      continue;
    }
    const shimMatch = trimmed.match(
      /^(github\.com\/microsoft\/typescript-go\/shim\/[A-Za-z0-9_/]+)\s+=>\s+\.\.\/ttsc\/shim\/([A-Za-z0-9_/]+)$/,
    );
    if (shimMatch) {
      const indent = line.match(/^\s*/)[0];
      out.push(
        `${indent}${shimMatch[1]} => ./shim-vendor/shim/${shimMatch[2]}`,
      );
      continue;
    }
    out.push(line);
  }
  fs.writeFileSync(publishedGoModOut, out.join("\n"));
  console.log(
    `build/build-wasm.cjs: emitted published go.mod -> ${path.relative(packageRoot, publishedGoModOut)}`,
  );
}

function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const wasmExecSrc = locateWasmExec();
  if (!wasmExecSrc) {
    throw new Error(
      "build/build-wasm.cjs: wasm_exec.js not located. Install Go 1.24+.",
    );
  }
  const stamp = buildStamp();
  const buildArguments = createBuildArguments(stamp);
  const cache = createGoBuildCache(
    createCacheOptions({
      buildArguments,
      force: process.argv.includes("--force") || !!process.env.TTSC_WASM_FORCE,
      wasmExecSrc,
    }),
  );
  if (cache.isCurrent()) {
    console.log(
      `build/build-wasm.cjs: cached ttsc.wasm is up to date (${(
        fs.statSync(wasmOut).size /
        1024 /
        1024
      ).toFixed(2)} MiB) -> skipping rebuild`,
    );
    return;
  }

  vendorShim();
  rewritePublishedGoMod();
  buildWasm(buildArguments);
  assertStamped(fs.readFileSync(wasmOut), stamp);
  stageWasmExec(wasmExecSrc, wasmExecOut);
  cache.write();
  console.log(
    `build/build-wasm.cjs: done. ttsc.wasm = ${(
      fs.statSync(wasmOut).size /
      1024 /
      1024
    ).toFixed(2)} MiB`,
  );
}

// Stage the matching runtime into build-owned regular output. Windows can
// preserve a Go module file's read-only attribute on copy; only the generated
// destination is made writable. Reject links and SDK aliases before chmod.
function stageWasmExec(source, destination) {
  try {
    const previous = fs.lstatSync(destination, { bigint: true });
    if (!previous.isFile() || previous.isSymbolicLink())
      throw new Error("WASM runtime destination is not an ordinary generated file");
    const sdk = fs.statSync(source, { bigint: true });
    if (
      previous.nlink !== 1n ||
      (previous.dev === sdk.dev && previous.ino === sdk.ino)
    )
      throw new Error("WASM runtime destination shares native file identity");
    fs.chmodSync(destination, 0o644);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  fs.copyFileSync(source, destination);
  fs.chmodSync(destination, 0o644);
}

if (require.main === module) main();

module.exports = {
  assertStamped,
  buildStamp,
  createBuildArguments,
  createCacheOptions,
  hostPackage,
  locateWasmExec,
  stageWasmExec,
};
