import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runTtsc } from "../../../../../packages/ttsc/src/launcher/internal/runTtsc";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies positional output after response overrides (#3495).
 *
 * 1. Clear the configured directory and change preserved JSX to JavaScript.
 * 2. Keep an explicit copy directory and let a later JSX option win.
 * 3. Check membership, diagnostics and when missing JavaScript is an error.
 * 4. Ask for a report of a copy and of a check, and name two files.
 * 5. Clear configured noEmit and keep the launcher's own check private.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the positional launcher with an in-process compiler and checks the actual copy, selected file, diagnostics and exit status.
 * @evidence contracts/testing.md#independent-expectations React Native uses .js and a cleared directory puts that file beside the source. A launcher directory mirrors the source below cwd. Only the named source belongs to the project.
 * @evidence contracts/testing.md#distinguishing-cases Response options clear a directory or change the suffix while an explicit launcher directory retains priority. A check rejects an excluded source and a type error. The same empty compiler output suffices for declarations and fails an ordinary JavaScript request.
 * @evidence contracts/testing.md#execution-ownership The unit owns its project and answers compiler commands through AuthoredCompiler. No child process starts.
 */
export function test_positional_response_options_control_the_public_copy(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-positional-"));
  const at = (file: string) => path.join(root, file);
  const file = "src/view.tsx";
  const source = "export const view = 1;\n";
  TestProject.writeFiles(root, {
    [file]: source,
    "src/outside.ts": "export {};",
  });
  const configure = (noEmit: boolean) =>
    fs.writeFileSync(
      at("tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          jsx: "preserve",
          noEmit,
          outDir: "dist",
          rootDir: "src",
        },
        files: [file],
      }),
    );
  configure(false);
  const compiler = new AuthoredCompiler(root);
  const run = (flags: string, ...args: string[]) => {
    fs.writeFileSync(at("flags.rsp"), flags + "\n");
    let stderr = "";
    let stdout = "";
    const argv = ["--cwd", root, "--binary", compiler.binary, ...args];
    const status = compiler.run(() =>
      runTtsc(argv, {
        stderr: { write: (text) => (stderr += text) },
        stdout: { write: (text) => (stdout += text) },
      }),
    );
    return { status, stderr, stdout };
  };
  const ok = (flags: string, ...args: string[]) => {
    const result = run(flags, ...args);
    assert.equal(result.status, 0, result.stderr);
  };
  ok("--jsx react-native --outDir null", file, "@flags.rsp");
  assert.ok(fs.existsSync(at("src/view.js")), "positional response output");
  assert.match(fs.readFileSync(at("src/view.js"), "utf8"), /view = 1/);
  // The emitting command has its own private layout and provenance checks.
  const commands = compiler.taken();
  const original = commands.filter(
    ({ args }) => args.includes("--showConfig") && !args.includes("--outDir"),
  );
  assert.equal(original.length, 1);
  assert.equal(fs.existsSync(at("dist/view.jsx")), false);
  fs.unlinkSync(at("src/view.js"));
  ok(
    "--jsx preserve --outDir null",
    file,
    "--outDir",
    "copy",
    "@flags.rsp",
    "--jsx",
    "react-native",
  );
  assert.ok(fs.existsSync(at("copy/src/view.js")));
  ok("--noEmit true", file, "@flags.rsp");
  const placement = "--outDir selected --jsx react";
  ok(placement + " --noEmit", file, "@flags.rsp");
  assert.equal(fs.existsSync(at("dist")), false);
  assert.equal(fs.existsSync(at("selected")), false);
  fs.writeFileSync(at(file), "// emits 0 files\n" + source);
  ok("--declaration --emitDeclarationOnly", file, "@flags.rsp");
  assert.equal(fs.existsSync(at("dist")), false);
  const missing = run("--declaration", file, "@flags.rsp");
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /emitted no JavaScript owned by .*view\.tsx/);
  fs.writeFileSync(at(file), source);
  const outside = run("--noEmit true", "src/outside.ts", "@flags.rsp");
  assert.notEqual(outside.status, 0);
  assert.match(outside.stderr, /outside\.ts/);
  fs.writeFileSync(at(file), 'const wrong: number = "text";\n');
  const failed = run("--noEmit true", file, "@flags.rsp");
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /TS2322/);
  fs.writeFileSync(at(file), source);
  const heading = `// ttsc: tsconfig=${at("tsconfig.json")} cwd=${root}`;
  const copy = path.join("reported", "src", "view.jsx");
  assert.deepEqual(run("", "--verbose", "--outDir", "reported", file), {
    status: 0,
    stderr: "",
    stdout: `${heading} emit=true\n// ttsc: emitted=1 files\n  + ${copy}\n${copy}\n`,
  });
  assert.deepEqual(run("", "--verbose", "--noEmit", file), {
    status: 0,
    stderr: "",
    stdout: `${heading} emit=false\n`,
  });
  assert.deepEqual(run("", file, "src/outside.ts"), {
    status: 2,
    stderr: "ttsc: single-file mode currently accepts exactly one input file\n",
    stdout: "",
  });
  configure(true);
  const reset = placement + " --noEmit null";
  ok(reset, "--noEmit", file, "@flags.rsp");
  assert.equal(fs.existsSync(at("dist")), false);
  ok(reset, file, "@flags.rsp");
  assert.match(fs.readFileSync(at("dist/view.js"), "utf8"), /view = 1/);
  assert.equal(fs.existsSync(at("dist/view.jsx")), false);
  assert.equal(fs.existsSync(at("selected")), false);
}
