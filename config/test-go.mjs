import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import platformPackage from "../packages/ttsc/build/platform-package.cjs";

// Keep independent Go populations observable when native tests fail. Go owns
// package discovery, per-package timeouts and the final test verdicts.
const root = fileURLToPath(new URL("../", import.meta.url));
// Go builds in the order of this list and starts no package's tests before every
// package listed earlier is built. The rule engine has the longest tests, so it
// compiles first and all other tests run beside its own. The two drivers follow
// by length. A pattern below adds no package twice, and a missing folder fails
// the command.
const longest = [
  "./packages/lint/linthost",
  "./packages/ttsc/test/driver",
  "./packages/ttsc/driver",
];
const lint = ["internal", "linthost", "rule"];
const firstParty = [
  ...longest,
  ...lint.map((name) => `./packages/lint/${name}/...`),
  ...["banner", "evidence", "paths", "strip", "ttsc", "wasm"].map(
    (name) => `./packages/${name}/...`,
  ),
];
// The programs that import the rule engine. `go test` compiles a package with
// its tests only after the package alone when another listed package imports it,
// so that one mistake is reported once. Listed above, they compiled the engine
// twice in a row, and the playground compiled typia's forty packages after every
// edit of the driver. A job of its own in test.yml compiles and tests them on
// Linux: node config/test-go.mjs programs. So none of them may hold a file that
// another system builds; refuseSystemFiles below requires it.
const programs = [
  "./website/compiler/...",
  "./packages/lint/plugin",
  "./packages/lint/tools/...",
];
// A unit test finds no program by name, so none runs Go, Node or a built host.
// Go splits -exec itself, without a shell. Forward slashes and quoted words
// preserve Windows drive paths and spaces there.
const inProcess = [
  process.execPath,
  fileURLToPath(new URL("./go-unit-exec.mjs", import.meta.url)),
]
  .map((word) => JSON.stringify(word.replaceAll(path.sep, "/")))
  .join(" ");
// The checks `go test` makes of every package before it runs the tests, as
// defaultVetFlags of cmd/go names them.
const checks = [
  "atomic",
  "bools",
  "buildtag",
  "directive",
  "errorsas",
  "ifaceassert",
  "nilfunc",
  "printf",
  "slog",
  "stringintconv",
  "tests",
].map((name) => `-${name}`);
// Without a mode, test the first-party packages. "programs" tests the programs
// instead. "vet" compiles and vets both with their tests, but links and runs
// nothing, so one broken file is known within minutes.
const mode = process.argv[2] ?? "test";
if (!["test", "programs", "vet"].includes(mode))
  throw new Error(`Unknown mode: ${mode}`);
// The time of every top-level test, known only from Go's event stream.
const tests = [];
const populations =
  mode === "vet" ? [] : [refuseOwnPrograms(), refuseUnlistedLintTests()];
if (mode === "programs") populations.push(refuseSystemFiles());
populations.push(await run([
  ...(mode === "programs" ? [] : firstParty),
  ...(mode === "test" ? [] : programs),
  // Recursive Go patterns stop at nested module boundaries, including shims.
  ...(mode === "programs" ? [] : ["shim/ast", "shim/compiler", "shim/vfs", "tools/gen_facade", "tools/gen_shims", "tools/shim_audit"]).map(
    (name) => `./packages/ttsc/${name}/...`,
  ),
]));
// Modules outside go.work, each with one or two small test binaries. They run
// together, because most of their time is a link that uses one processor. Every
// one runs even when another fails.
if (mode !== "programs") populations.push(...await Promise.all([
  ["packages/ttsc/test/go-transformer", "./..."],
  ["packages/ttsc/test/fixtures/process-observer", "./..."],
  // Its compile-probe folder builds only inside a host.
  ["packages/unplugin/test/fixtures/native-transform-producer", "."],
  // Go admits the bridges' imports of the compiler's internal tree only inside
  // their own module graph.
  ["packages/ttsc/bridge/ast", "./..."],
  ["packages/ttsc/bridge/compiler", "./..."],
  ["packages/ttsc/bridge/vfs", "./..."],
].map(([module, packages]) => run([packages], module))));
if (tests.length) {
  console.log("Slowest Go tests");
  for (const { Package, Test, Elapsed } of tests
    .sort((left, right) => right.Elapsed - left.Elapsed)
    .slice(0, 40))
    console.log(`  ${Elapsed.toFixed(2)}s ${Package} ${Test}`);
}
process.exitCode = populations.find((status) => status !== 0) ?? 0;

// A test can still start a program by its path: its own binary, or the Go SDK it
// was built with. No test source may name either, or bypass the package os/exec.
function refuseOwnPrograms() {
  const { status, stdout, stderr } = spawnSync(
    "git",
    [
      "grep", "-nE",
      String.raw`os\.(StartProcess|Executable)\(|os\.Args\[0\]|runtime\.GOROOT\(|(syscall|unix|windows)\.(ForkExec|Exec|StartProcess|CreateProcess)\(`,
      "--", "packages/*_test.go", "packages/*/test/internal/*.go", "website/compiler/*_test.go",
    ],
    { cwd: root, encoding: "utf8" },
  );
  if (status === 1) return 0;
  console.error(
    status === 0
      ? `A unit test must not start a process:\n${stdout}`
      : `The search for programs in Go tests failed: ${stderr}`,
  );
  return 1;
}

// The lint folders are named one by one, so a test in another folder would run
// nowhere without a word.
function refuseUnlistedLintTests() {
  const { status, stdout, stderr } = spawnSync(
    "git",
    [
      "ls-files", "--", "packages/lint/*_test.go",
      ...lint.map((name) => `:(exclude)packages/lint/${name}/`),
    ],
    { cwd: root, encoding: "utf8" },
  );
  if (status === 0 && stdout === "") return 0;
  console.error(
    status === 0
      ? `config/test-go.mjs lists no folder of these tests:\n${stdout}`
      : `The search for unlisted Go tests failed: ${stderr}`,
  );
  return 1;
}

// The programs are compiled on one system, so every system must build the same
// files of them. A part of one system belongs in a package of its own, which
// the units of each system compile, such as packages/lint/internal/heapprofile.
function refuseSystemFiles() {
  const [linux, ...others] = ["linux", "windows", "darwin"].map((system) => {
    const { status, stdout, stderr } = spawnSync(
      "go",
      [
        "list", "-f",
        "{{.ImportPath}} {{.GoFiles}} {{.TestGoFiles}} {{.XTestGoFiles}}",
        ...programs,
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, ...platformPackage.COMPILE.env, GOOS: system },
      },
    );
    return status === 0 ? stdout : `The files for ${system} are unknown: ${stderr}`;
  });
  const differing = others.filter((files) => files !== linux);
  if (differing.length === 0 && linux.startsWith("github.com/")) return 0;
  console.error(
    `Each system must build the same files of these programs:\n${[linux, ...differing].join("\n")}`,
  );
  return 1;
}

// Await each complete Go population and retain launch failures and native
// child exit codes. No command shell interprets Go arguments or environment.
//
// Go's cache separates packages by these compile settings. Tests that differ
// from the shipped build would compile the whole TypeScript compiler again.
//
// TTSC_CI_GO_JSON names a file that receives Go's -json event stream for the
// CI receipt gate. The console still reads like plain `go test`: package
// lines print as they arrive, a test's own output prints only when it fails,
// and the slowest tests are named at the end.
//
// TTSC_CI_GO_VETTED says that the mode "vet" already passed for these files on
// this system, so the tests do not repeat its checks. A `module` lies outside
// go.work.
async function run(packages, module) {
  const { COMPILE } = platformPackage;
  const json = mode === "vet" ? undefined : process.env.TTSC_CI_GO_JSON;
  if (json && !path.isAbsolute(json))
    throw new Error(`TTSC_CI_GO_JSON must be an absolute file path: ${json}`);
  const args = [
    ...(module ? ["-C", module] : []),
    ...(mode === "vet"
      ? ["vet", ...COMPILE.flags, ...checks]
      : [
          "test",
          ...COMPILE.flags,
          ...(json ? ["-json"] : []),
          ...(process.env.TTSC_CI_GO_VETTED ? ["-vet=off"] : []),
          "-count=1",
          "-exec",
          inProcess,
        ]),
    ...packages,
  ];
  const child = spawn("go", args, {
    cwd: root,
    env: {
      ...process.env,
      ...COMPILE.env,
      ...(module ? { GOWORK: "off" } : {}),
    },
    stdio: ["inherit", json ? "pipe" : "inherit", "inherit"],
  });
  const exited = new Promise((resolve) => {
    child.once("error", (error) => {
      console.error(error);
      resolve(1);
    });
    child.once("close", (code, signal) => {
      if (signal) console.error(`Go ${mode} terminated by ${signal}`);
      resolve(code ?? 1);
    });
  });
  if (json) {
    const sink = fs.openSync(json, "a");
    const pending = new Map();
    try {
      for await (const line of readline.createInterface({
        input: child.stdout,
        crlfDelay: Infinity,
      })) {
        fs.writeSync(sink, line + "\n");
        renderGoEvent(line, pending);
      }
      for (const output of pending.values()) process.stdout.write(output);
    } finally {
      fs.closeSync(sink);
    }
  }
  return exited;
}

function renderGoEvent(line, pending) {
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    process.stdout.write(line + "\n");
    return;
  }
  if (row.Test === undefined) {
    // A test binary that dies mid-test (a panic or timeout) reports no
    // terminal event for its running tests, only the package's own lines.
    // Plain `go test` shows their output first, so print it before them.
    for (const [key, output] of pending)
      if (key.startsWith(`${row.Package}\0`)) {
        process.stdout.write(output);
        pending.delete(key);
      }
    if (typeof row.Output === "string") process.stdout.write(row.Output);
    return;
  }
  const key = `${row.Package}\0${row.Test}`;
  if (row.Action === "output") {
    pending.set(key, (pending.get(key) ?? "") + row.Output);
    return;
  }
  if (row.Action === "fail") process.stdout.write(pending.get(key) ?? "");
  if (row.Action === "pass" || row.Action === "fail" || row.Action === "skip") {
    pending.delete(key);
    // A parent's time already holds its subtests.
    if (!row.Test.includes("/")) tests.push(row);
  }
}
