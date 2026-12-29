import fs from "node:fs";
import path from "node:path";
import type {
  ITtscCompilerContext,
  ITtscCompilerTransformation,
  TtscCompilerTransformRequest,
} from "ttsc";
import { compilerInputTextHash } from "ttsc/internal/compiler-input";

import type { TtscUnpluginOptions } from "../../../../../packages/unplugin/src/core/options/TtscUnpluginOptions";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import type { TtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/TtscTransformCache";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { shareTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/session/shareTtscTransformCache";
import { transformTtsc } from "../../../../../packages/unplugin/src/core/transform/transformTtsc";
import type { TtscTransformHooks } from "../../../../../packages/unplugin/src/core/transform/watch/TtscTransformHooks";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * A real project of two sources whose compiler is supplied. The compiler marks
 * each source it reads, and the project records every request for it.
 * `observed` replaces operations through which the project is read, and
 * `config` names the file that configures it.
 */
export function createSuppliedCompilerProject(
  observed: Partial<TtscTransformFilesystemOperations> = {},
  config: "jsconfig.json" | "tsconfig.json" = "tsconfig.json",
) {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-generation-"),
  );
  TestProject.writeFiles(root, {
    "src/a.ts": "export const a = 1;\n",
    "src/b.ts": "export const b = 1;\n",
    [config]: '{"include":["src"]}',
  });
  const requests: {
    /** The text of the tsconfig that the request names. */
    config: string;
    context: ITtscCompilerContext;
    reuse: TtscCompilerTransformRequest | undefined;
    /** Whether the scratch directory exists while the project compiles. */
    scratch: boolean;
  }[] = [];
  const read = (file: string): string =>
    fs.readFileSync(path.join(root, file), "utf8");
  /** What a compiler that read the project's current files returns. */
  const compiled = (): ITtscCompilerTransformation.ISuccess => {
    const sources = fs
      .readdirSync(path.join(root, "src"))
      .map((name) => `src/${name}`);
    const inputs = [...sources, config];
    const hash = (file: string): string =>
      compilerInputTextHash(Buffer.from(read(file)));
    return {
      type: "success",
      typescript: Object.fromEntries(
        sources.map((file) => [file, `/* compiled */ ${read(file)}`]),
      ),
      graph: {
        configs: [config],
        edges: Object.fromEntries(sources.map((file) => [file, []])),
        globals: [],
        inputHashes: Object.fromEntries(
          inputs.map((file) => [file, hash(file)]),
        ),
        inputObservations: Object.fromEntries(
          inputs.map((file) => [
            file,
            {
              readFile: { hash: hash(file), ok: true as const },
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
  const operations: Partial<TtscTransformFilesystemOperations> = {
    compile: (context, reuse) => {
      requests.push({
        config: fs.readFileSync(context.tsconfig!, "utf8"),
        context,
        reuse,
        scratch: fs.existsSync(String(context.env?.TMPDIR)),
      });
      return project.answer();
    },
    // A worker that waits for another one looks again after a turn.
    pause: () => new Promise((resolve) => setImmediate(resolve)),
    watch: () => {
      throw new Error("no notifications");
    },
    ...observed,
  };
  const caches: TtscTransformCache[] = [];
  /** One host process: a cache of its own and what it is asked for. */
  const open = (storeIO?: typeof fs.promises) => {
    const cache = createTtscTransformCache({ ...operations, storeIO });
    caches.push(cache);
    return {
      cache,
      request: (
        name: string,
        options: TtscUnpluginOptions = {},
        hooks?: TtscTransformHooks,
      ) =>
        transformTtsc(
          path.join(root, "src", name),
          read(`src/${name}`),
          resolveOptions({
            project: path.join(root, config),
            ...options,
          }),
          undefined,
          cache,
          hooks,
        ).then((result) => result?.code),
    };
  };
  const main = open();
  const project = {
    /** The compiler's next answers; replace it to answer otherwise. */
    answer: async (): Promise<ITtscCompilerTransformation> => compiled(),
    /** Requests since the last call. */
    asked: () => requests.splice(0),
    cache: main.cache,
    compiled,
    file: (name: string) => path.join(root, "src", name),
    read: (name: string) => read(`src/${name}`),
    release: () => {
      for (const cache of caches) resetTtscTransformCache(cache);
    },
    request: main.request,
    root,
    /** A further worker that shares its compiles through `store`. */
    worker: (store: string, storeIO?: typeof fs.promises) => {
      const worker = open(storeIO);
      shareTtscTransformCache(worker.cache, store);
      return worker;
    },
    write: (name: string, text: string) =>
      fs.writeFileSync(path.join(root, "src", name), text),
  };
  return project;
}
