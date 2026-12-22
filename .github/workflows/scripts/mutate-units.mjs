import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Breaks the product once per listed fault and reports which unit test caught
// each. For the cache and test campaign; remove it with experiment.yml.
//
//   node .github/workflows/scripts/mutate-units.mjs <<'FAULTS'
//   @@ packages/ttsc/src/a.ts units test_a,test_b
//   <<<<
//   if (count > 0)
//   ====
//   if (count >= 0)
//   >>>>
//   @@ packages/lint/linthost/b.go go ./packages/lint/linthost=^TestB$
//   ...
//   FAULTS
//
// The old text must occur once. Every check first runs on the intact product;
// one that fails there proves nothing, so its faults stay untried and count as
// open. `units` names terms of the --include filter.
const repository = fileURLToPath(new URL("../../../", import.meta.url));
const faults = parse(fs.readFileSync(0, "utf8"));
if (!faults.length) throw new Error("No fault given");

const intact = new Map();
for (const { check } of faults)
  if (!intact.has(check)) {
    const { outcome, output } = run(check);
    if (outcome !== "SURVIVED") {
      console.log(output);
      console.log(`RED      ${check.join(" ")} fails on the intact product`);
    }
    intact.set(check, outcome === "SURVIVED");
  }

const open = [];
for (const [index, { file, check, before, after }] of faults.entries()) {
  const location = path.join(repository, file);
  const source = fs.readFileSync(location, "utf8");
  const label = `${index + 1}. ${file}: ${before.trim().split("\n")[0]}`;
  if (!intact.get(check)) {
    open.push(label);
    console.log(`UNTRIED  ${label}`);
    continue;
  }
  if (source.split(before).length !== 2) {
    open.push(label);
    console.log(
      `INVALID  ${label}\n         the old text occurs ${source.split(before).length - 1} times`,
    );
    continue;
  }
  let result;
  try {
    fs.writeFileSync(location, source.replace(before, () => after));
    result = run(check);
  } finally {
    fs.writeFileSync(location, source);
  }
  console.log(`${result.outcome.padEnd(8)} ${label}`);
  for (const name of result.names) console.log(`         ${name}`);
  if (result.outcome === "CAUGHT") continue;
  open.push(label);
  if (result.outcome === "INVALID") console.log(result.output);
}
console.log(`${faults.length - open.length} of ${faults.length} faults caught`);
if (open.length) process.exitCode = 1;

/** Run one check and tell a caught fault from one that does not compile. */
function run(check) {
  const [kind, target] = check;
  const [population, pattern] = target.split("=");
  const args =
    kind === "go"
      ? ["test", "-count=1", ...(pattern ? ["-run", pattern] : []), population]
      : [
          "--import",
          "./config/register-unit-loader.mjs",
          "config/test-units.mjs",
          `--include=${target}`,
        ];
  const result = spawnSync(kind === "go" ? "go" : process.execPath, args, {
    cwd: repository,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  const output = result.stdout + result.stderr;
  const names = [
    ...new Set(
      (kind === "go"
        ? [...output.matchAll(/^\s*--- FAIL: (\S+)/gm)]
        : [...output.matchAll(/^ {2}- (test_\w+) \(/gm)]
      ).map((match) => match[1]),
    ),
  ];
  const broken =
    /\[(build|setup) failed\]|no tests to run|Test import failed|No tests matched|SyntaxError: /.test(
      output,
    );
  return {
    output,
    names,
    outcome: broken ? "INVALID" : result.status === 0 ? "SURVIVED" : "CAUGHT",
  };
}

function parse(text) {
  const faults = [];
  const checks = new Map();
  let fault;
  let part;
  for (const line of text.split(/\r?\n/)) {
    if (part === undefined && line.startsWith("@@ ")) {
      const [file, kind, ...target] = line.slice(3).trim().split(/\s+/);
      if (!["go", "units"].includes(kind) || target.length !== 1)
        throw new Error(`Expected "@@ <file> units|go <target>": ${line}`);
      const key = `${kind} ${target[0]}`;
      if (!checks.has(key)) checks.set(key, [kind, target[0]]);
      fault = { file, check: checks.get(key), before: [], after: [] };
    } else if (part === undefined && line === "<<<<" && fault) part = "before";
    else if (part === "before" && line === "====") part = "after";
    else if (part === "after" && line === ">>>>") {
      faults.push({
        ...fault,
        before: fault.before.join("\n"),
        after: fault.after.join("\n"),
      });
      fault = part = undefined;
    } else if (part !== undefined) fault[part].push(line);
    else if (line.trim()) throw new Error(`Unexpected line: ${line}`);
  }
  if (fault) throw new Error(`Unfinished fault in ${fault.file}`);
  return faults;
}
