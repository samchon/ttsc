import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type {
  ITtscCompilerContext,
  ITtscCompilerTransformReuse,
  ITtscCompilerTransformation,
} from "ttsc";
import { compilerInputTextHash } from "ttsc/internal/compiler-input";

import type { TtscUnpluginOptions } from "../../../../../packages/unplugin/src/core/options/TtscUnpluginOptions";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { transformTtsc } from "../../../../../packages/unplugin/src/core/transform/transformTtsc";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the whole path from a module request to its delivered text around a
 * supplied compiler: what the adapter asks it, how often, and what it does with
 * every class of answer.
 *
 * A request too few serves a stale module, and a request too many compiles the
 * project again for nothing. The compiler is supplied and reads the project's
 * real files, so its answer is wrong exactly where a row makes it wrong.
 *
 * 1. Request two modules at once and again, and compare the one compiler request.
 * 2. Edit, add and remove a source and give another overlay; compare each request
 *    and the delivered text.
 * 3. Answer with an outdated result, move the project during a compile, report
 *    diagnostics, report an exception and throw.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc runs whole over a real project and cache; only the compile is supplied through the observed filesystem.
 * @evidence contracts/testing.md#independent-expectations The delivered text is the literal marker and the text on disk. The request fields come from the public compiler context, and the counts from which states were already answered.
 * @evidence contracts/testing.md#distinguishing-cases Joined and repeated requests contrast with an edit, a new file, a removed file and another overlay. Current, outdated and overtaken answers, diagnostics, an exception and a rejection are separate rows, each with its recovery.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. No process runs and no native watch opens, so every delivery is proven from the recorded state.
 */
export async function test_generation_asks_the_compiler_only_for_a_state_it_has_not_answered(): Promise<void> {
  await assertStates();
  await assertAnswers();
}

/** A project whose compiler marks each source, and records what it was asked. */
function createProject() {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-generation-"),
  );
  TestProject.writeFiles(root, {
    "src/a.ts": "export const a = 1;\n",
    "src/b.ts": "export const b = 1;\n",
    "tsconfig.json": '{"include":["src"]}',
  });
  const requests: {
    context: ITtscCompilerContext;
    reuse: ITtscCompilerTransformReuse | undefined;
    scratch: boolean;
  }[] = [];
  const read = (file: string): string =>
    fs.readFileSync(path.join(root, file), "utf8");
  /** What a compiler that read the project's current files returns. */
  const compiled = (): ITtscCompilerTransformation.ISuccess => {
    const sources = fs
      .readdirSync(path.join(root, "src"))
      .map((name) => `src/${name}`);
    const inputs = [...sources, "tsconfig.json"];
    const hash = (file: string): string =>
      compilerInputTextHash(Buffer.from(read(file)));
    return {
      type: "success",
      typescript: Object.fromEntries(
        sources.map((file) => [file, `/* compiled */ ${read(file)}`]),
      ),
      graph: {
        configs: ["tsconfig.json"],
        edges: Object.fromEntries(sources.map((file) => [file, []])),
        globals: [],
        inputHashes: Object.fromEntries(
          inputs.map((file) => [file, hash(file)]),
        ),
        inputObservations: Object.fromEntries(
          inputs.map((file) => [
            file,
            {
              readFile: {
                hash: hash(file),
                ok: true as const,
              },
              realpath: { ok: true as const, path: path.join(root, file) },
            },
          ]),
        ),
        inputRealpaths: Object.fromEntries(
          inputs.map((file) => [file, path.join(root, file)]),
        ),
      },
    };
  };
  const project = {
    answer: async (): Promise<ITtscCompilerTransformation> => compiled(),
    compiled,
    file: (name: string) => path.join(root, "src", name),
    /** Requests since the last call. */
    asked: () => requests.splice(0),
    request: (name: string, options: TtscUnpluginOptions = {}) =>
      transformTtsc(
        path.join(root, "src", name),
        read(`src/${name}`),
        resolveOptions({
          project: path.join(root, "tsconfig.json"),
          ...options,
        }),
        undefined,
        cache,
      ).then((result) => result?.code),
    release: () => resetTtscTransformCache(cache),
    root,
    write: (name: string, text: string) =>
      fs.writeFileSync(path.join(root, "src", name), text),
  };
  const cache = createTtscTransformCache({
    compile: (context, reuse) => {
      requests.push({
        context,
        reuse,
        scratch: fs.existsSync(String(context.env?.TMPDIR)),
      });
      return project.answer();
    },
    watch: () => {
      throw new Error("no notifications");
    },
  });
  return project;
}

async function assertStates(): Promise<void> {
  const project = createProject();
  try {
    // 1. One state, one request, however many modules ask for it.
    assert.deepEqual(
      await Promise.all([project.request("a.ts"), project.request("b.ts")]),
      [
        "/* compiled */ export const a = 1;\n",
        "/* compiled */ export const b = 1;\n",
      ],
    );
    const [first, ...others] = project.asked();
    assert.ok(first);
    assert.equal(others.length, 0, "two modules share one compile");
    const { env, ...context } = first.context;
    assert.deepEqual(context, {
      cwd: project.root,
      pluginConfigDir: project.root,
      plugins: undefined,
      projectRoot: project.root,
      tsconfig: path.join(project.root, "tsconfig.json"),
    });
    assert.equal(first.reuse, undefined, "nothing was compiled before");
    assert.equal(first.scratch, true, "the scratch exists while it compiles");
    assert.equal(env!.TEMP, env!.TMPDIR);
    assert.equal(env!.TMP, env!.TMPDIR);
    assert.notEqual(env!.TMPDIR, process.env.TMPDIR);
    assert.equal(fs.existsSync(env!.TMPDIR!), false, "and is removed after");
    assert.equal(env!.TTSC_SEMANTIC_CONFIG_PATH, undefined);
    for (const [name, value] of Object.entries(process.env))
      if (!/^(TEMP|TMP|TMPDIR|TTSC_.*)$/i.test(name))
        assert.equal(env![name], value, `the host's ${name}`);
    await project.request("a.ts");
    await project.request("b.ts");
    assert.equal(project.asked().length, 0, "an answered state");

    // 2. Every other state is asked for once, naming what it follows.
    project.write("a.ts", "export const a = 22;\n");
    assert.equal(
      await project.request("a.ts"),
      "/* compiled */ export const a = 22;\n",
    );
    const [edited, ...repeated] = project.asked();
    assert.equal(repeated.length, 0);
    assert.equal(edited!.reuse?.previous.type, "success");
    assert.deepEqual(edited!.reuse?.changed, [project.file("a.ts")]);
    assert.equal(edited!.reuse?.complete, true);
    assert.equal(edited!.reuse?.invalidate, undefined);
    assert.ok(edited!.reuse?.lease, "a persistent cache leases its host");
    await project.request("b.ts");
    assert.equal(project.asked().length, 0, "the sibling joins the edit");

    project.write("c.ts", "export const c = 1;\n");
    assert.equal(
      await project.request("c.ts"),
      "/* compiled */ export const c = 1;\n",
    );
    const [added] = project.asked();
    assert.equal(added!.reuse?.invalidate, true, "a new file is no edit");
    assert.equal(added!.reuse?.changed, undefined);
    fs.rmSync(project.file("c.ts"));
    await project.request("a.ts");
    assert.equal(project.asked()[0]!.reuse?.invalidate, true, "nor a removal");

    await project.request("a.ts", { compilerOptions: { strict: true } });
    const [overlaid] = project.asked();
    assert.equal(
      overlaid!.reuse,
      undefined,
      "another overlay, another project",
    );
    assert.notEqual(overlaid!.context.tsconfig, context.tsconfig);
    assert.equal(overlaid!.context.pluginConfigDir, project.root);
    assert.equal(
      overlaid!.context.env!.TTSC_SEMANTIC_CONFIG_PATH,
      context.tsconfig,
    );
    await project.request("a.ts");
    assert.equal(project.asked().length, 0, "both stay answered");
  } finally {
    project.release();
  }
}

async function assertAnswers(): Promise<void> {
  const project = createProject();
  try {
    // An outdated answer is refused, and the retry trusts no certificate.
    await project.request("a.ts");
    project.asked();
    const outdated = project.compiled();
    project.write("a.ts", "export const a = 333;\n");
    const answers = [outdated];
    project.answer = async () => answers.shift() ?? project.compiled();
    assert.equal(
      await project.request("a.ts"),
      "/* compiled */ export const a = 333;\n",
      "an outdated text is never delivered",
    );
    const [certified, retried, ...more] = project.asked();
    assert.equal(more.length, 0);
    assert.equal(certified!.reuse?.complete, true);
    assert.equal(retried!.reuse?.invalidate, true);

    // The project moves while it compiles.
    let moved = false;
    project.answer = async () => {
      const result = project.compiled();
      if (!moved) project.write("b.ts", "export const b = 4444;\n");
      moved = true;
      return result;
    };
    project.write("a.ts", "export const a = 55555;\n");
    await project.request("a.ts");
    assert.equal(project.asked().length, 2, "an overtaken compile is repeated");
    assert.equal(
      await project.request("b.ts"),
      "/* compiled */ export const b = 4444;\n",
    );
    assert.equal(project.asked().length, 0);

    // Diagnostics are an answer about the state, and hold as long as it does.
    project.answer = async () => ({
      ...project.compiled(),
      type: "failure" as const,
      diagnostics: [
        {
          category: "error" as const,
          code: 2322,
          file: project.file("a.ts"),
          messageText: "supplied diagnostic",
        },
      ],
    });
    project.write("a.ts", "export const a = 'broken';\n");
    await assert.rejects(project.request("a.ts"), /supplied diagnostic/);
    await assert.rejects(project.request("a.ts"), /supplied diagnostic/);
    assert.equal(project.asked().length, 1, "a failed state is answered too");

    project.answer = async () => ({
      type: "exception" as const,
      error: new Error("supplied exception"),
    });
    project.write("a.ts", "export const a = 'worse!';\n");
    await assert.rejects(project.request("a.ts"), /supplied exception/);
    project.asked();

    // A compiler that throws answered nothing, so it is asked again.
    project.answer = async () => {
      throw new Error("supplied rejection");
    };
    project.write("a.ts", "export const a = 'thrown one';\n");
    for (let turn = 0; turn < 2; turn += 1) {
      await assert.rejects(project.request("a.ts"), /supplied rejection/);
      assert.equal(project.asked().length, 1, "no answer is kept");
    }

    project.answer = async () => project.compiled();
    assert.equal(
      await project.request("a.ts"),
      "/* compiled */ export const a = 'thrown one';\n",
    );
    assert.equal(project.asked().length, 1, "the repair compiles once");
  } finally {
    project.release();
  }
}
