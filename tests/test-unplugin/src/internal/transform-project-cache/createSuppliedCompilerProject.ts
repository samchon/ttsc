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
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { transformTtsc } from "../../../../../packages/unplugin/src/core/transform/transformTtsc";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * A real project of two sources whose compiler is supplied. The compiler marks
 * each source it reads, and the project records every request for it.
 */
export function createSuppliedCompilerProject() {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-generation-"),
  );
  TestProject.writeFiles(root, {
    "src/a.ts": "export const a = 1;\n",
    "src/b.ts": "export const b = 1;\n",
    "tsconfig.json": '{"include":["src"]}',
  });
  const requests: {
    /** The text of the tsconfig that the request names. */
    config: string;
    context: ITtscCompilerContext;
    reuse: ITtscCompilerTransformReuse | undefined;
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
    watch: () => {
      throw new Error("no notifications");
    },
  };
  const cache = createTtscTransformCache(operations);
  const project = {
    /** The compiler's next answers; replace it to answer otherwise. */
    answer: async (): Promise<ITtscCompilerTransformation> => compiled(),
    /** Requests since the last call. */
    asked: () => requests.splice(0),
    cache,
    compiled,
    file: (name: string) => path.join(root, "src", name),
    read: (name: string) => read(`src/${name}`),
    release: () => resetTtscTransformCache(cache),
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
    root,
    write: (name: string, text: string) =>
      fs.writeFileSync(path.join(root, "src", name), text),
  };
  return project;
}
