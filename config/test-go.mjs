import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import platformPackage from "../packages/ttsc/build/platform-package.cjs";
import { createGoTestReport } from "./go-test-report.mjs";
import { prepareGoUnitCheck, prepareGoUnitGuard } from "./go-unit-guard.mjs";
import { goBridgeTestModules } from "./goBridgeTestModules.ts";
import { judgeUnitCoverage } from "./judgeUnitCoverage.ts";
import { readGoCoverage } from "./readGoCoverage.ts";
import { unlistedGoTests } from "./unlistedGoTests.ts";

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
const firstParty = [
  ...longest,
  ...["internal", "linthost", "rule"].map(
    (name) => `./packages/lint/${name}/...`,
  ),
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
// Recursive Go patterns stop at nested module boundaries, including shims.
const nestedModules = [
  "shim/ast",
  "shim/compiler",
  "shim/vfs",
  "tools/bridgetypes",
  "tools/gen_facade",
  "tools/gen_shims",
  "tools/shim_audit",
].map((name) => `./packages/ttsc/${name}/...`);
// Modules outside go.work, each with one or two small test binaries.
const standaloneModules = [
  ["config/go-unit-guard", "./check"],
  ["config/go-unit-guard", "./link"],
  ["packages/ttsc/test/go-transformer", "./..."],
  ["packages/ttsc/test/fixtures/process-observer", "./..."],
  // Its compile-probe folder builds only inside a host.
  ["packages/unplugin/test/fixtures/native-transform-producer", "."],
];
// A unit test finds no program by name, so a product that looks for Go or Node
// reports it as missing. go-unit-guard.mjs refuses a program named by its path.
// It also refuses connections to other machines, writes outside the temporary
// folder of the test binary and waits for real time.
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
const report = createGoTestReport();
// With TTSC_CI_COVERAGE, Go counts which statements of the tested packages run.
// Every test binary leaves its counts here (go-unit-exec.mjs).
const counts =
  process.env.TTSC_CI_COVERAGE && mode !== "vet"
    ? fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-go-coverage-"))
    : undefined;
// The driver's tests also run the bridges, whose modules replace the shims.
const BRIDGES = "github.com/microsoft/TypeScript/tsc/shim/...";
const { bridges, status } = testFolders();
const populations = [status];
// go-unit-guard/check refuses a test that replaces a package variable, and a
// function of the system that the guard does not know.
const [guard, check] =
  mode === "vet"
    ? [[]]
    : await Promise.all([prepareGoUnitGuard(), prepareGoUnitCheck()]);
const checked = [];
if (mode === "programs") populations.push(refuseSystemFiles());
populations.push(
  await run(
    [
      ...(mode === "programs" ? [] : firstParty),
      ...(mode === "test" ? [] : programs),
      ...(mode === "programs" ? [] : nestedModules),
    ],
    undefined,
    mode === "programs" ? programs : [...firstParty, BRIDGES],
  ),
);
// Modules outside go.work run together, because most of their time is a link
// that uses one processor. Every one runs even when another fails.
if (mode !== "programs")
  populations.push(
    ...(await Promise.all(
      [
        ...standaloneModules,
        // Go admits the bridges' imports of the compiler's internal tree only inside
        // their own module graph.
        ...bridges.map((directory) => [directory, "./...", [BRIDGES]]),
      ].map(([module, packages, covered]) => run([packages], module, covered)),
    )),
  );
populations.push(...(await Promise.all(checked)));
const unplanned = report.finish();
for (const failure of unplanned) console.error(failure);
populations.push(unplanned.length ? 1 : 0);
if (counts !== undefined)
  try {
    populations.push(judgeCoverage(counts));
  } finally {
    fs.rmSync(counts, { force: true, recursive: true });
  }
process.exitCode = populations.find((status) => status !== 0) ?? 0;

// Holds each package to its limit in unit-coverage.json. A run that already
// failed only shows its coverage, and its status stays.
function judgeCoverage(folder) {
  const failed = populations.some((status) => status !== 0);
  const profile = path.join(folder, "profile.txt");
  const { status, error } = spawnSync(
    "go",
    ["tool", "covdata", "textfmt", `-i=${folder}`, `-o=${profile}`],
    { cwd: root, stdio: "inherit" },
  );
  if (status !== 0) {
    console.error(
      `The coverage of the tests is unreadable: ${error ?? status}`,
    );
    return 1;
  }
  const limits = JSON.parse(
    fs.readFileSync(new URL("./unit-coverage.json", import.meta.url), "utf8"),
  );
  const { report, failures } = judgeUnitCoverage(
    readGoCoverage(fs.readFileSync(profile, "utf8")),
    failed ? undefined : mode === "programs" ? limits.programs : limits.go,
  );
  console.log(report.join("\n"));
  for (const failure of failures) console.error(failure);
  return failures.length ? 1 : 0;
}

// Discover the bridge modules. The folders of lint are listed by hand above, so
// refuse a lint test that neither list reaches. Every mode asks, because "vet"
// answers within minutes and the tests of each list run in a job of their own.
function testFolders() {
  const { status, stdout, stderr, error } = spawnSync(
    "git",
    [
      "--no-optional-locks",
      "ls-files",
      "-z",
      "--",
      "config/*go.mod",
      "packages/*go.mod",
      "website/compiler/*go.mod",
      "config/*_test.go",
      "packages/*_test.go",
      "website/compiler/*_test.go",
    ],
    { cwd: root, encoding: "utf8" },
  );
  if (status !== 0) {
    console.error(`The search for Go tests failed: ${error ?? stderr}`);
    return { bridges: [], status: 1 };
  }
  const files = stdout.split("\0");
  const tracked = files.filter(Boolean);
  const bridges = goBridgeTestModules(tracked);
  const modules = tracked
    .filter((file) => path.posix.basename(file) === "go.mod")
    .map((file) => path.posix.dirname(file));
  const tests = tracked.filter((file) => file.endsWith("_test.go"));
  const patterns = [
    ...firstParty,
    ...programs,
    ...nestedModules,
    ...standaloneModules.map(([directory, target]) =>
      target === "."
        ? `./${directory}`
        : `./${path.posix.join(directory, target)}`,
    ),
    ...bridges.map((directory) => `./${directory}/...`),
  ];
  const unlisted = unlistedGoTests(tests, patterns, modules);
  if (unlisted.length)
    console.error(
      `config/test-go.mjs lists no folder of these tests:\n${unlisted.join("\n")}`,
    );
  return { bridges, status: unlisted.length ? 1 : 0 };
}

// The programs are compiled on one system, so every system must build the same
// files of them. A part of one system belongs in a package of its own, which
// the units of each system compile, such as packages/lint/internal/heapprofile.
function refuseSystemFiles() {
  const [linux, ...others] = ["linux", "windows", "darwin"].map((system) => {
    const { status, stdout, stderr } = spawnSync(
      "go",
      [
        "list",
        "-f",
        "{{.ImportPath}} {{.GoFiles}} {{.TestGoFiles}} {{.XTestGoFiles}}",
        ...programs,
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, ...platformPackage.COMPILE.env, GOOS: system },
      },
    );
    return status === 0
      ? stdout
      : `The files for ${system} are unknown: ${stderr}`;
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
// go-test-report.mjs reads Go's -json event stream, prints it and judges the
// skips. TTSC_CI_GO_JSON names a file that receives the stream as well, for the
// CI receipt gate.
//
// TTSC_CI_GO_VETTED says that the mode "vet" already passed for these files on
// this system, so the tests do not repeat its checks. A `module` lies outside
// go.work. The patterns in `covered` name the packages whose statements count.
async function run(packages, module, covered) {
  const { COMPILE } = platformPackage;
  const tested = mode !== "vet";
  const json = tested ? process.env.TTSC_CI_GO_JSON : undefined;
  if (json && !path.isAbsolute(json))
    throw new Error(`TTSC_CI_GO_JSON must be an absolute file path: ${json}`);
  const args = [
    ...(module ? ["-C", module] : []),
    ...(!tested
      ? ["vet", ...COMPILE.flags, ...checks]
      : [
          "test",
          ...COMPILE.flags,
          "-json",
          ...(process.env.TTSC_CI_GO_VETTED ? ["-vet=off"] : []),
          "-count=1",
          ...(counts && covered
            ? ["-cover", "-covermode=set", `-coverpkg=${covered.join(",")}`]
            : []),
          ...guard,
          "-exec",
          inProcess,
        ]),
    ...packages,
  ];
  const start = (command, words, folder, output) => {
    const child = spawn(command, words, {
      cwd: folder,
      env: {
        ...process.env,
        ...COMPILE.env,
        ...(module ? { GOWORK: "off" } : {}),
        ...(counts ? { TTSC_GO_COVERAGE: counts } : {}),
      },
      stdio: ["inherit", output, "inherit"],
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
    return { child, exited };
  };
  const { child, exited } = start(
    "go",
    args,
    root,
    tested ? "pipe" : "inherit",
  );
  if (!tested) return exited;
  const sink = json ? fs.openSync(json, "a") : undefined;
  const stream = report.open();
  try {
    for await (const line of readline.createInterface({
      input: child.stdout,
      crlfDelay: Infinity,
    })) {
      if (sink !== undefined) fs.writeSync(sink, line + "\n");
      stream.line(line);
    }
    stream.end();
  } finally {
    if (sink !== undefined) fs.closeSync(sink);
  }
  const verdict = await exited;
  // The tests just compiled what the check reads, so it takes that from Go's
  // cache. The next tests run beside it.
  const words = [...COMPILE.flags, ...packages];
  checked.push(
    start(check, words, path.join(root, module ?? ""), "inherit").exited,
  );
  return verdict;
}
