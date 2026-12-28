// Temporary: shows that the regression tests of this branch fail on the
// unrepaired sources. .github/workflows/reproductions.yml explains how to
// register a case. Both are removed before the pull request is complete.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import platformPackage from "../../packages/ttsc/build/platform-package.cjs";

const BASE = "8561f94cc73da76c7d34a676c58d0732873f2be1";
const KEYS = ["failures", "issue", "moved", "os", "revert", "tests", "with"];
// go.work names modules, and the base has other ones than this branch.
const TREE = [
  "benchmarks",
  "config",
  "go.work",
  "packages",
  "tests",
  "website",
];
const folder = path.dirname(fileURLToPath(import.meta.url));
const WORKERS = fs
  .readdirSync(folder)
  .filter((name) => /^w\d+\.json$/.test(name))
  .map((name) => path.basename(name, ".json"))
  .sort();
const root = path.resolve(folder, "../..");
const cases = WORKERS.flatMap((worker) =>
  JSON.parse(fs.readFileSync(path.join(folder, `${worker}.json`), "utf8")).map(
    (entry, index) => admit({ ...entry, label: `${worker}[${index}]` }),
  ),
).filter((entry) => (entry.os ?? ["linux"]).includes(process.platform));

if (process.argv.includes("--count")) {
  console.log(cases.length);
  process.exit(0);
}

let built;
const pending = new Set(cases);
// Cases on the base tree share one build and one run. One that this run does
// not reproduce, for example beside a file that does not compile there, decides
// alone.
const shared = cases.filter((entry) => entry.revert === undefined);
if (shared.length > 1)
  for (const entry of attempt(shared)) pending.delete(entry);
for (const entry of [...pending])
  for (const reproduced of attempt([entry])) pending.delete(reproduced);

for (const entry of cases)
  console.log(
    `${pending.has(entry) ? "NOT REPRODUCED" : "reproduced"} ${entry.label} #${entry.issue} ${entry.tests.join(" ")}`,
  );
if (pending.size !== 0) process.exitCode = 1;

// Refuse a registration that could report a failure it does not explain.
function admit(entry) {
  const problem = (text) => {
    throw new Error(`${entry.label}: ${text}`);
  };
  for (const key of Object.keys(entry))
    if (key !== "label" && !KEYS.includes(key)) problem(`unknown key ${key}`);
  if (!Number.isInteger(entry.issue)) problem("issue must be a number");
  for (const key of ["failures", "tests"])
    if (!Array.isArray(entry[key]) || entry[key].length === 0)
      problem(`${key} must name at least one item`);
  for (const file of [...entry.tests, ...(entry.with ?? [])])
    if (!fs.existsSync(path.join(root, file))) problem(`${file} is missing`);
  if (entry.moved !== undefined && entry.revert !== undefined)
    problem("moved serves the base tree, and revert runs on this one");
  // Only a path of HEAD below TREE gets its own text back after an attempt.
  for (const file of Object.keys(entry.moved ?? {}))
    if (
      !TREE.includes(file.split("/")[0]) ||
      !fs.existsSync(path.join(root, file))
    )
      problem(`moved names ${file}, which this branch does not have`);
  for (const file of entry.tests) namesOf(file);
  return entry;
}

// Lay the cases' files over the base tree, or the base's product files over
// this tree, then run the tests and return the cases that failed as they say.
// Only the output of a case's own tests counts for it. An import or compile
// error elsewhere in the run therefore cannot borrow another case's text.
function attempt(selected) {
  const [{ revert }] = selected;
  restore("HEAD", TREE);
  if (revert !== undefined) restore(BASE, revert);
  else {
    restore(BASE, TREE);
    restore("HEAD", [
      ...new Set(
        selected.flatMap((entry) => [...entry.tests, ...(entry.with ?? [])]),
      ),
    ]);
    for (const { moved } of selected)
      for (const [file, text] of Object.entries(moved ?? {})) {
        const target = path.join(root, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, `${text}\n`);
      }
  }
  const files = [...new Set(selected.flatMap((entry) => entry.tests))];
  const outputs = new Map([
    ...runGo(files.filter((file) => file.endsWith(".go"))),
    ...runUnits(
      files.filter((file) => file.endsWith(".ts")),
      JSON.stringify(
        revert ?? selected.map((entry) => [entry.with ?? [], entry.moved]),
      ),
    ),
  ]);
  // A case may revert a file outside TREE.
  restore("HEAD", [...TREE, ...(revert ?? [])]);
  return selected.filter((entry) => {
    const missing = [];
    const own = [];
    for (const file of entry.tests)
      for (const name of namesOf(file)) {
        const output = outputs.get(`${file} ${name}`);
        if (output === undefined) missing.push(`a failure of ${name}`);
        else if (!entry.failures.some((text) => output.includes(text)))
          missing.push(`a registered text in the output of ${name}`);
        own.push(output ?? "");
      }
    for (const text of entry.failures)
      if (!own.some((output) => output.includes(text))) missing.push(text);
    for (const text of missing) console.log(`${entry.label} lacks: ${text}`);
    return missing.length === 0;
  });
}

// The test functions of a Go file, or the case that a unit file is named after.
function namesOf(file) {
  if (file.endsWith(".ts")) return [path.basename(file, ".ts")];
  const names = [
    ...fs
      .readFileSync(path.join(root, file), "utf8")
      .matchAll(/^func (Test\w+)\(/gm),
  ].map(([, name]) => name);
  if (names.length === 0) throw new Error(`${file} declares no test`);
  return names;
}

// Modules outside go.work run in their own module graph, as in
// config/test-go.mjs. Answers what each failed test printed, its subtests
// included, by its file and name.
function runGo(files) {
  const { COMPILE } = platformPackage;
  const modules = new Map();
  const names = new Set();
  for (const file of files) {
    for (const name of namesOf(file)) names.add(name);
    const module = moduleOf(path.posix.dirname(file));
    const packages = modules.get(module) ?? new Set();
    packages.add(
      `./${path.posix.relative(module, path.posix.dirname(file)) || "."}`,
    );
    modules.set(module, packages);
  }
  const printed = new Map();
  for (const [module, packages] of modules) {
    const output = execute(
      "go",
      [
        "test",
        ...COMPILE.flags,
        "-vet=off",
        "-count=1",
        "-json",
        "-run",
        `^(${[...names].join("|")})$`,
        ...packages,
      ],
      module,
      { ...COMPILE.env, ...(module === "" ? {} : { GOWORK: "off" }) },
    );
    for (const line of output.split("\n")) {
      if (!line.startsWith("{")) continue;
      const { Output, Package, Test } = JSON.parse(line);
      if (Test === undefined || Output === undefined) continue;
      const key = `${Package} ${Test.split("/")[0]}`;
      printed.set(key, (printed.get(key) ?? "") + Output);
    }
  }
  return files.flatMap((file) =>
    namesOf(file).flatMap((name) => {
      const output = printed.get(`${importPathOf(file)} ${name}`);
      return output?.includes(`--- FAIL: ${name} (`)
        ? [[`${file} ${name}`, output]]
        : [];
    }),
  );
}

function importPathOf(file) {
  const directory = path.posix.dirname(file);
  for (let at = directory; at !== "."; at = path.posix.dirname(at)) {
    const manifest = path.join(root, at, "go.mod");
    if (!fs.existsSync(manifest)) continue;
    const [, module] = /^module (\S+)/m.exec(fs.readFileSync(manifest, "utf8"));
    return path.posix.join(module, path.posix.relative(at, directory));
  }
  throw new Error(`${file} lies in no module`);
}

function moduleOf(directory) {
  const work = fs.readFileSync(path.join(root, "go.work"), "utf8");
  for (let at = directory; at !== "."; at = path.posix.dirname(at))
    if (fs.existsSync(path.join(root, at, "go.mod")))
      return new RegExp(`^\\t\\./${at}$`, "m").test(work) ? "" : at;
  throw new Error(`${directory} lies in no module`);
}

// The units import the built JavaScript of these packages, so it must come from
// the tree under test. The runner prints a unit's output as one block that ends
// with the line of its result, so the text above that line is its own.
function runUnits(files, tree) {
  if (files.length === 0) return [];
  if (built !== tree) {
    for (const name of ["evidence", "lint", "ttsc"])
      fs.rmSync(path.join(root, "packages", name, "lib"), {
        force: true,
        recursive: true,
      });
    const pnpm = [
      "--filter=@ttsc/lint",
      "--filter=@ttsc/evidence",
      "--filter=ttsc",
    ];
    execute("pnpm", [...pnpm, "exec", "tsc", "--noCheck"], "");
    execute("pnpm", ["--filter=ttsc", "exec", "node", "build/pack.cjs"], "");
    built = tree;
  }
  const packages = new Map();
  for (const file of files) {
    const [, owner] = /^(tests\/test-[^/]+)\//.exec(file);
    packages.set(owner, [...(packages.get(owner) ?? []), file]);
  }
  return [...packages].flatMap(([owner, units]) => {
    const output = execute(
      process.execPath,
      [
        "--import",
        "../../config/register-unit-loader.mjs",
        "src/index.ts",
        `--include=${units.map((file) => path.posix.basename(file)).join(",")}`,
      ],
      owner,
    );
    const blocks = new Map(
      [...output.matchAll(/([\s\S]*?)^  - (\w+): (.*)$/gm)].map(
        ([, text, name, result]) => [name, { result, text }],
      ),
    );
    return units.flatMap((file) => {
      const name = path.posix.basename(file, ".ts");
      const block = blocks.get(name);
      return block?.result.trimEnd() === "FAILED"
        ? [[`${file} ${name}`, block.text]]
        : [];
    });
  });
}

function restore(source, files) {
  const { status, stderr } = spawnSync(
    "git",
    ["restore", `--source=${source}`, "--staged", "--worktree", "--", ...files],
    { cwd: root, encoding: "utf8" },
  );
  if (status !== 0) throw new Error(`git restore ${source} failed: ${stderr}`);
}

function execute(command, args, directory, env = {}) {
  console.log(`::group::${command} ${args.join(" ")}`);
  const { error, stdout, stderr } = spawnSync(command, args, {
    cwd: path.join(root, directory),
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 1 << 30,
    shell: command === "pnpm" && process.platform === "win32",
  });
  if (error) throw error;
  // Unit names are colored even when they are written to a pipe.
  const output = `${stdout}${stderr}`.replace(/\x1b\[[0-9;]*m/g, "");
  console.log(output);
  console.log("::endgroup::");
  return output;
}
