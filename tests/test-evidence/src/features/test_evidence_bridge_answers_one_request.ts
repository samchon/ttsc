import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import vm from "node:vm";

import { loadPrismaModels } from "../../../../packages/evidence/src/internal/loadPrismaModels";
import { loadSwaggerOperations } from "../../../../packages/evidence/src/internal/loadSwaggerOperations";

interface IHost {
  argv: string[];
  execPath: string;
  exitCode?: number;
  stderr: { write(text: string): void };
  stdin: Readable;
  stdout: { write(text: string): void };
}

/**
 * Verifies the program of the evidence bridge answers one request through the
 * loader that the project has installed.
 *
 * The native graph runs `native/bridge.cjs` in a Node.js process of its own.
 * The program takes that process as a parameter, so everything it does is
 * visible here. The Go case `TestEvidenceBridge` proves that the graph sends
 * exactly this file, what it passes and how it reads each end.
 *
 * 1. Ask a loader of an installed package, with a request whose characters are
 *    split between chunks, and require what the supplied recorder observed
 *    beside the answer.
 * 2. Fail the installation, the loader's name, the request and the loader, and
 *    require the reason and the exit code.
 * 3. Require the package to export both loaders under the names the graph asks
 *    for.
 *
 * @evidence contracts/testing.md#behavioral-verification The authored program resolves @ttsc/evidence from the project of its first argument, passes the decoded request to the loader of its second and writes the JSON of the awaited result. Every failure leaves standard output empty, its message on standard error and exit code 1.
 * @evidence contracts/testing.md#independent-expectations The installed loaders are small modules of this case that return or throw literals, and the request is compared as the object that was sent.
 * @evidence contracts/testing.md#distinguishing-cases An absent package, an absent loader, a request that is no JSON, a rejected promise and a thrown value that is no Error fail at different steps. A Korean word split inside a character arrives whole. Only the .wasm file beside a loaded module is recorded, not another file there or a .wasm file elsewhere.
 * @evidence contracts/testing.md#execution-ownership The matching src/features function calls the program in the source-unit process over a temporary directory that is removed in finally. Nothing is started.
 */
export async function test_evidence_bridge_answers_one_request(): Promise<void> {
  // The graph sends the text around `module` and `require` alone, so another
  // name of a CommonJS file must not be used.
  const module: { exports: unknown } = { exports: {} };
  vm.compileFunction(
    fs.readFileSync(
      new URL(
        "../../../../packages/evidence/native/bridge.cjs",
        import.meta.url,
      ),
      "utf8",
    ),
    ["module", "require"],
  )(module, createRequire(import.meta.url));
  const { runEvidenceBridge } = module.exports as {
    runEvidenceBridge(host: IHost): Promise<void>;
  };
  // A recorder that hooks nothing and reports the order of its calls.
  const recorder = `"use strict";
const calls = [];
module.exports = {
  createResolutionInputRecorder: () => ({
    recordFile: (file) => calls.push(require("node:path").basename(file)),
    finish: () => ({ complete: true, inputs: calls }),
  }),
  observeResolutions: (recorder) =>
    calls.push(typeof recorder.finish === "function" ? "observed" : "lost"),
};
`;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-evidence-bridge-"));
  const ask = async (
    project: string,
    loader: string,
    request: string,
  ): Promise<{ code?: number; stderr: string; stdout: string }> => {
    const written = { stderr: "", stdout: "" };
    const bytes = Buffer.from(`${request}\n${recorder}`);
    const host: IHost = {
      argv: ["node", project, loader],
      execPath: "/the/runtime",
      stderr: { write: (text) => void (written.stderr += text) },
      // One byte a chunk splits every character that has more.
      stdin: Readable.from(
        Array.from(bytes, (byte) => Buffer.from([byte])),
        { objectMode: false },
      ),
      stdout: { write: (text) => void (written.stdout += text) },
    };
    await runEvidenceBridge(host);
    return { code: host.exitCode, ...written };
  };
  try {
    const home = path.join(root, "home");
    const installed = path.join(home, "node_modules", "@ttsc", "evidence");
    const internal = path.join(installed, "lib", "internal");
    fs.mkdirSync(internal, { recursive: true });
    fs.writeFileSync(
      path.join(installed, "package.json"),
      '{"name":"@ttsc/evidence"}',
    );
    for (const [name, body] of Object.entries({
      echo: "async (request) => ({ request })",
      reject: 'async () => { throw new Error("the document is broken"); }',
      text: '() => { throw "plain text"; }',
    }))
      fs.writeFileSync(
        path.join(internal, `${name}.js`),
        `exports.${name} = ${body};`,
      );
    for (const name of ["parser.wasm", "parser.d.ts"])
      fs.writeFileSync(path.join(internal, name), "");
    fs.writeFileSync(path.join(installed, "elsewhere.wasm"), "");
    const project = path.join(home, "project");
    fs.mkdirSync(project);

    const request = { root: project, sources: ["명세/요구사항.json"] };
    assert.deepEqual(await ask(project, "echo", JSON.stringify(request)), {
      code: undefined,
      stderr: "",
      stdout: JSON.stringify({
        request,
        observed: {
          executable: "/the/runtime",
          complete: true,
          inputs: ["observed", "parser.wasm"],
        },
      }),
    });

    for (const [loader, body, reason] of [
      ["reject", "{}", /^the document is broken$/],
      ["text", "{}", /^plain text$/],
      ["echo", '{"root":', /JSON/],
      ["echo", "", /JSON/],
      ["absent", "{}", /Cannot find module .*absent\.js/],
    ] as const) {
      const failed = await ask(project, loader, body);
      assert.equal(failed.code, 1, loader);
      assert.equal(failed.stdout, "", loader);
      assert.match(failed.stderr, reason);
    }
    // Another project, since Node.js remembers what it resolved for the first.
    const bare = path.join(root, "bare");
    fs.mkdirSync(bare);
    const absent = await ask(bare, "echo", "{}");
    assert.equal(absent.code, 1);
    assert.match(
      absent.stderr,
      /Cannot find module '@ttsc\/evidence\/package\.json'/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  // The names the two bridges of the native graph pass.
  assert.equal(loadPrismaModels.name, "loadPrismaModels");
  assert.equal(loadSwaggerOperations.name, "loadSwaggerOperations");
}
