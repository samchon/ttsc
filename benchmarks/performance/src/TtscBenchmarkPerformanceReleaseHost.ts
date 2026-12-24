import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { ITtscBenchmarkPerformanceRelease } from "./structures/ITtscBenchmarkPerformanceRelease.ts";

/**
 * The bundler or Metro process of a measure, which loads one variant's adapter.
 *
 * Node runs this module by removing its types alone, without the harness's
 * loader, which would otherwise run inside the measured process and its
 * workers. So it declares no namespace and imports only types and packages.
 *
 * It works in the current directory, says `IDLE` when it has nothing left to
 * do, and ends with a line `RESULT` that holds its times.
 */
export class TtscBenchmarkPerformanceReleaseHost {
  /** Bundlers that the comparison builds with. */
  static readonly BUNDLERS: readonly string[] = ["rollup", "webpack", "rspack"];

  /** Edits of one watch session or worker. */
  static readonly EDITS: number = 5;

  /**
   * Runs the role that the arguments name.
   *
   * @param arguments_ Role, path of the edited source, path of the tools'
   *   manifest, directory of the installed packages, and the bundler.
   */
  static async main(arguments_: readonly string[]): Promise<void> {
    const [role, edited, manifest, packages, bundler] = arguments_;
    const host = new TtscBenchmarkPerformanceReleaseHost(
      edited!,
      createRequire(manifest!),
      packages!,
      bundler ?? "",
    );
    const times: Record<string, number[]> =
      role === "build"
        ? await host.build()
        : role === "watch"
          ? await host.watch()
          : role === "metro"
            ? await host.metro()
            : await host.worker();
    const result: ITtscBenchmarkPerformanceRelease.IHostResult = { times };
    process.stdout.write(`RESULT ${JSON.stringify(result)}\n`, () =>
      process.exit(0),
    );
  }

  private readonly edited: string;
  private readonly tools: NodeJS.Require;
  private readonly packages: string;
  private readonly bundler: string;

  private constructor(
    edited: string,
    tools: NodeJS.Require,
    packages: string,
    bundler: string,
  ) {
    this.edited = edited;
    this.tools = tools;
    this.packages = packages;
    this.bundler = bundler;
  }

  private get output(): string {
    return path.join(process.cwd(), "out", `${this.bundler}.js`);
  }

  private async build(): Promise<Record<string, number[]>> {
    const started: number = performance.now();
    if (this.bundler === "rollup") {
      const options = this.rollup();
      const bundle = await this.tools("rollup").rollup(options);
      await bundle.write(options.output);
      await bundle.close();
    } else {
      const compiler = this.webpack();
      await new Promise<void>((resolve, reject) =>
        compiler.run((error: unknown, stats: any) => {
          const problem: string = this.problems(error, stats);
          if (problem !== "") reject(new Error(problem));
          else resolve();
        }),
      );
      await new Promise((resolve) => compiler.close(resolve));
    }
    const took: number = performance.now() - started;
    if (fs.statSync(this.output).size < 500_000)
      throw new Error("the bundle lacks most of the project");
    return { build: [took] };
  }

  private async watch(): Promise<Record<string, number[]>> {
    const original: string = fs.readFileSync(this.edited, "utf8");
    let problem: string = "";
    let waiting: { marker: string; resolve: (at: number) => void } | undefined;
    const built = (failure: string): void => {
      const at: number = performance.now();
      problem = failure;
      if (failure !== "" || waiting === undefined) return;
      const text: string = fs.readFileSync(this.output, "utf8");
      if (!text.includes(waiting.marker)) return;
      if (text.includes("strip-me-")) problem = "the plugin did not run";
      else waiting.resolve(at);
    };
    const until = (marker: string): Promise<number> =>
      new Promise((resolve, reject) => {
        const limit: NodeJS.Timeout = setTimeout(
          () => reject(new Error(`no build with ${marker}\n${problem}`)),
          300_000,
        );
        waiting = {
          marker,
          resolve: (at) => {
            clearTimeout(limit);
            waiting = undefined;
            resolve(at);
          },
        };
      });
    let close: () => Promise<unknown> = async () => {};
    try {
      const first: Promise<number> = until("serializeCompilerError");
      const started: number = performance.now();
      if (this.bundler === "rollup") {
        const watcher = this.tools("rollup").watch({
          ...this.rollup(),
          watch: { clearScreen: false },
        });
        close = () => watcher.close();
        watcher.on("event", (event: any) => {
          if (event.code === "BUNDLE_END") built("");
          if (event.code === "ERROR") built(String(event.error?.message));
          void event.result?.close();
        });
      } else {
        const watching = this.webpack().watch(
          { aggregateTimeout: 20 },
          (error: unknown, stats: any) => built(this.problems(error, stats)),
        );
        close = () => new Promise((resolve) => watching.close(resolve));
      }
      const start: number = (await first) - started;
      await sleep(5_000);
      const edits: number[] = [];
      for (
        let index: number = 1;
        index <= TtscBenchmarkPerformanceReleaseHost.EDITS;
        ++index
      ) {
        const next: Promise<number> = until(`probe-${index}-end`);
        const from: number = performance.now();
        fs.writeFileSync(this.edited, original + this.addition(index));
        edits.push((await next) - from);
        await sleep(3_000);
      }
      await this.rest();
      return { start: [start], edit: edits };
    } finally {
      fs.writeFileSync(this.edited, original);
      await close();
    }
  }

  /** What Metro's main process does; its worker is a process of its own. */
  private async metro(): Promise<Record<string, number[]>> {
    const projectRoot: string = process.cwd();
    const upstream: string = path.join(
      path.dirname(this.tools.resolve("./package.json")),
      "fixtures/shared/upstream.cjs",
    );
    const { withTtsc } = this.tools(
      path.join(this.packages, "@ttsc/metro/lib/index.js"),
    );
    const started: number = performance.now();
    const config = await withTtsc({
      projectRoot,
      transformer: { babelTransformerPath: upstream },
    });
    const configured: number = performance.now();
    process.env.TTSC_BENCH_TRANSFORMER =
      config.transformer.babelTransformerPath;
    this.tools(config.transformer.babelTransformerPath).getCacheKey({
      projectRoot,
    });
    const keyed: number = performance.now();
    const [, entry, , ...rest] = process.argv;
    const worker: ChildProcess = spawn(
      process.execPath,
      [entry!, "worker", ...rest],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    let text: string = "";
    worker.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      text += chunk;
      if (chunk.includes("IDLE\n")) process.stdout.write("IDLE\n");
    });
    const status: number | null = await new Promise((resolve) =>
      worker.once("close", resolve),
    );
    const line: string | undefined = /^RESULT (.*)$/m.exec(text)?.[1];
    if (status !== 0 || line === undefined)
      throw new Error(`the worker ended with ${status}\n${text}`);
    const answer = JSON.parse(
      line,
    ) as ITtscBenchmarkPerformanceRelease.IHostResult;
    return {
      config: [configured - started],
      key: [keyed - configured],
      ...answer.times,
    };
  }

  private async worker(): Promise<Record<string, number[]>> {
    const transformer = this.tools(process.env.TTSC_BENCH_TRANSFORMER!);
    const deliver = (filename: string): Promise<any> =>
      transformer.transform({
        filename,
        options: { projectRoot: process.cwd() },
        src: fs.readFileSync(filename, "utf8"),
      });
    const time = async (task: () => Promise<unknown>): Promise<number> => {
      const from: number = performance.now();
      await task();
      return performance.now() - from;
    };
    const files: string[] = fs
      .readdirSync("src", { encoding: "utf8", recursive: true })
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts"))
      .map((name) => path.join("src", name));
    const all = async (): Promise<void> => {
      for (const file of files) await deliver(file);
    };
    const edited: string = path.relative(process.cwd(), this.edited);
    const first: number = await time(() => deliver(edited));
    const every: number = await time(all);
    const again: number = await time(all);
    const original: string = fs.readFileSync(edited, "utf8");
    try {
      const edits: number[] = [];
      for (
        let index: number = 1;
        index <= TtscBenchmarkPerformanceReleaseHost.EDITS;
        ++index
      ) {
        fs.writeFileSync(edited, original + this.addition(index));
        const from: number = performance.now();
        const { ast } = await deliver(edited);
        edits.push(performance.now() - from);
        if (
          !ast.source.includes(`probe-${index}-end`) ||
          ast.source.includes("strip-me-")
        )
          throw new Error("the edit was not transformed");
      }
      await this.rest();
      return { first: [first], all: [every], again: [again], edit: edits };
    } finally {
      fs.writeFileSync(edited, original);
    }
  }

  /** Lets idle work end, and leaves the harness time to read the memory. */
  private async rest(): Promise<void> {
    await sleep(5_000);
    process.stdout.write("IDLE\n");
    await sleep(1_500);
  }

  /** What an edit appends, from the environment the harness gives. */
  private addition(index: number): string {
    return process.env.TTSC_BENCH_ADDITION!.replaceAll("%", String(index));
  }

  private adapter(): unknown {
    const loaded = this.tools(
      path.join(this.packages, `@ttsc/unplugin/lib/${this.bundler}.js`),
    );
    return (loaded.default ?? loaded)();
  }

  private external(request: string): boolean {
    return !request.startsWith("\0") && !/^[./]/.test(request);
  }

  private rollup(): any {
    const resolve = this.tools("@rollup/plugin-node-resolve");
    return {
      external: (id: string) => this.external(id),
      input: path.resolve("src/index.ts"),
      onwarn() {},
      output: { file: this.output, format: "cjs" },
      plugins: [
        this.adapter(),
        {
          name: "types",
          transform: (code: string, id: string) =>
            id.endsWith(".ts")
              ? {
                  code: this.tools("esbuild").transformSync(code, {
                    loader: "ts",
                    target: "esnext",
                  }).code,
                  map: null,
                }
              : null,
        },
        (resolve.default ?? resolve)({ extensions: [".ts", ".js"] }),
      ],
      shimMissingExports: true,
      treeshake: false,
    };
  }

  private webpack(): any {
    const create =
      this.bundler === "webpack"
        ? this.tools("webpack")
        : this.tools("@rspack/core").rspack;
    // The bundlers take a loader only by its path.
    const loader: string = path.resolve("types.cjs");
    fs.writeFileSync(
      loader,
      `const { transformSync } = require(${JSON.stringify(this.tools.resolve("esbuild"))});\n` +
        'module.exports = (code) => transformSync(code, { loader: "ts", target: "esnext" }).code;\n',
    );
    return create({
      context: process.cwd(),
      devtool: false,
      entry: path.resolve("src/index.ts"),
      externals: [
        ({ request }: { request: string }, done: (...values: any[]) => void) =>
          this.external(request) ? done(null, `commonjs ${request}`) : done(),
      ],
      mode: "development",
      module: {
        rules: [
          {
            enforce: "post",
            test: /\.ts$/,
            type: "javascript/auto",
            use: loader,
          },
        ],
      },
      output: {
        filename: path.basename(this.output),
        path: path.dirname(this.output),
      },
      plugins: [this.adapter()],
      resolve: { extensions: [".ts", ".js"] },
      target: "node",
    });
  }

  private problems(error: unknown, stats: any): string {
    if (error) return String(error);
    return stats.hasErrors()
      ? stats
          .toJson({ all: false, errors: true })
          .errors.slice(0, 5)
          .map((entry: any) => `${entry.moduleName ?? ""} ${entry.message}`)
          .join("\n")
      : "";
  }
}
