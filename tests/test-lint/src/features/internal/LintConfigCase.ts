import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { evaluateConfigWithTtsx } from "../../../../../packages/lint/src/internal/evaluateLintConfig";
import { TestProject } from "../../../../utils/src/TestProject";
import { TestLintPlugin } from "./TestLintPlugin";

/** Authored lint-config trees, and the evaluation the loader processes run. */
export namespace LintConfigCase {
  export type Result = ReturnType<typeof evaluateConfigWithTtsx>;
  export type Dependency = NonNullable<Result["dependencies"]>[number];

  /** The directory of the evaluation and of the loader programs around it. */
  export const LOADERS = path.join(TestLintPlugin.PACKAGE_ROOT, "linthost");

  /** The record of one evaluation, and what it did to make it. */
  export interface IGraph {
    /** How often the content of an input was read. */
    reads: number;
    finalizeDependencies: () => Dependency[];
    /** The resolve hook, which asks `next` what a request resolves to. */
    resolve: (
      specifier: string,
      context: { conditions: string[]; parentURL?: string },
      next: () => { url: string },
    ) => { url: string };
  }

  /** What one evaluation asks the environment. */
  export interface IEnvironment {
    /** Stands for `process.env` while the config runs. */
    observed: NodeJS.ProcessEnv;
    finalize: () => NonNullable<Result["environment"]>;
    /** Runs work that is not the config's own. */
    quietly: <T>(run: () => T) => T;
  }

  const { createDependencyGraph, createEnvironmentRecord, evaluateLintConfig } =
    createRequire(import.meta.url)(
      path.join(LOADERS, "config_evaluation.cjs"),
    ) as {
      createDependencyGraph: (
        configUrl: string,
        resolutionRoot: string,
      ) => IGraph;
      createEnvironmentRecord: () => IEnvironment;
      evaluateLintConfig: (
        configUrl: string,
        resolutionRoot: string,
        chain: readonly string[] | null,
        options?: { compiled?: boolean },
      ) => Promise<Result>;
    };

  /** Writes a tree by relative path and returns its physical root. */
  export function tree(files: Record<string, string>): string {
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-lint-config-"),
    );
    TestProject.writeFiles(root, files);
    return root;
  }

  /**
   * Evaluates a config in this process as a loader process does. The module
   * system keeps the first answer of a file, so a tree is evaluated once.
   */
  export function evaluate(
    config: string,
    chain: readonly string[] | null = [config],
    options?: { compiled?: boolean },
  ): Promise<Result> {
    return evaluateLintConfig(
      pathToFileURL(config).href,
      path.dirname(config),
      chain,
      options,
    );
  }

  /** Starts to observe the environment of this process. */
  export function environment(): IEnvironment {
    return createEnvironmentRecord();
  }

  /** Starts the record of a config's evaluation without evaluating it. */
  export function graph(config: string): IGraph {
    return createDependencyGraph(
      pathToFileURL(config).href,
      path.dirname(config),
    );
  }

  /** The factory's context for a project that names its config. */
  export function context(config: string, project = path.dirname(config)) {
    return {
      ...TestLintPlugin.factoryContext({
        transform: "@ttsc/lint",
        configFile: config,
      }),
      cwd: project,
      pluginConfigDir: project,
      projectRoot: project,
      tsconfig: path.join(project, "tsconfig.json"),
    };
  }

  export function sha256(text: string | Buffer): string {
    return createHash("sha256").update(text).digest("hex");
  }

  /** The record an evaluation makes of a watched file. */
  export function fileRecord(file: string): Dependency {
    return {
      digest: sha256(fs.readFileSync(file)),
      identityStable: true,
      kind: "file",
      path: file,
      realpath: fs.realpathSync.native(file),
      scope: "watch",
    };
  }
}
