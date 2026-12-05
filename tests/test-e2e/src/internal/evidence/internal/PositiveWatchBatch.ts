import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { EvidenceProcessOwnership } from "../../../../../utils/src/evidence/EvidenceProcessOwnership";
import type { ICreateProjectProps } from "../../../../../utils/src/evidence/ICreateProjectProps";
import { FixtureFiles } from "../../FixtureFiles";
import { TransitionProject } from "./TransitionProject";
import {
  FIRST_BUILD_TIMEOUT,
  type IRunResult,
  type ITtscEvidenceProject,
  assertStatus,
  createProject,
  privatizeLibrary,
  startWatch,
} from "./index";
import { positiveWatchCases } from "./positiveWatchCases";

/**
 * Owns one real positive watcher and its independently checked mutation phases.
 *
 * Original fixture corpora activate sequentially at their original primary
 * roots. Config and source-topology changes legitimately reload the Program;
 * Markdown-only residency is measured within its phase. Staged keeps its first
 * position and name; changed parser capability is isolated in a detached
 * private Evidence library. Initially missing Swagger runs first so its parent
 * is genuinely absent; empty Markdown follows with its original .keep before
 * the covered Alpha phase. Each real build transcript is forwarded unchanged
 * with its requested phase; unknown process closure blocks every later fixture
 * mutation and cleanup.
 *
 * @evidence contracts/common.md#principled-implementation Original primary graph settings, compiler options, include populations and authored mutation bytes exercise the same actual watcher; an independent canonical cold check keeps identical physical inputs. Plain default consumer configs remain plain, typed named consumers retain their public type checks, and file-qualified links retain their original primary/sibling layout.
 * @evidence contracts/common.md#clear-and-simple-design One owner prepares the consumer/library, exposes guarded writes/removal with recorded bytes or absence and settled-cycle operations, forwards each actual build transcript with its phase, collects assertion failures and independently requests watcher closure and fixture cleanup before throwing.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Real results, process telemetry and cache proof come from the selected host. The legacy and candidate each keep one selected producer for their live and cold checks, and library deletion occurs only after verified detachment.
 * @evidence contracts/common.md#meaningful-documentation Explains first-claim identity, same-directory cold oracle, bounded settle/reset behavior, config-driven Program reloads and final irreversible private loader revocation.
 * @evidence contracts/performance.md#efficient-algorithms Activation visits the previous and next finite authored file maps once and mutation resets read only tracked changed paths. Settling consumes actual cycles while awaiting idle and rejects a batch exceeding eight cycles. Empty owned directories remain until final cleanup rather than recursively scanning each transition.
 * @evidence contracts/performance.md#reuse-equivalent-work Watch consumers share one producer, workspace and watcher lifetime. Missing Swagger is preserved at actual startup; empty Markdown and later source/config/include populations activate at genuine phase boundaries and may reload Programs. The candidate joins its linked external-input checks to the Alpha phase. One fresh cold Program and one private library preserve the differential and the two final parser controls.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One workspace, private library and native watcher remain until all phases finish. The batch joins the watcher and releases the project only when it owns it. Unknown descendant closure retains inputs and blocks writes, while failures aggregate. Session transcript retention belongs to startWatch; logging forwards each actual consumed cycle once.
 * @evidence contracts/portability.md#os-neutral-implementation Native path APIs construct exact owned roots, existing helpers own junction detachment and Node process execution, and source/protocol literals remain platform-neutral. Physical ancestor targets stay outside compiler project membership.
 */
export namespace PositiveWatchBatch {
  /**
   * Executes one real watcher and preserves each original case's failure
   * identity.
   */
  export async function run(
    preparation: Pick<
      ICreateProjectProps,
      "workspaceParent" | "preparedModules"
    > = {},
    linked?: {
      project: ITtscEvidenceProject;
      alpha: Pick<
        ICreateProjectProps,
        "files" | "workspaceFiles" | "lintConfig"
      >;
      examine: (context: positiveWatchCases.Context) => Promise<void>;
    },
  ): Promise<void> {
    const failures: unknown[] = [];
    const check = (assertion: () => void): void => {
      try {
        assertion();
      } catch (error) {
        failures.push(error);
      }
    };
    let project: ITtscEvidenceProject | undefined;
    let watcher: ReturnType<typeof startWatch> | undefined;
    try {
      const authored = watchScenes(linked);
      if (linked === undefined) {
        project = createProject({
          ...authored[0].props,
          ...preparation,
          name: "positive-watch-batch",
        });
      } else {
        project = linked.project;
        TransitionProject.enter(project, {
          lintConfig: authored[0].props.lintConfig,
          files: authored[0].props.files,
          compilerOptions: { exactOptionalPropertyTypes: true },
        });
      }
      const owned = project;
      const library = privatizeLibrary(owned.directory);
      assert.ok(
        !fs.lstatSync(library).isSymbolicLink(),
        "Loader revocation requires an actual detached private directory.",
      );
      watcher = startWatch(owned.directory, { diagnostics: true });
      const session = watcher;
      console.log(
        "Positive watch owned workspace: " +
          owned.workspace +
          "; private library: " +
          library,
      );
      let observation = authored[0].props.name + " initial baseline";
      let observedCycles = 0;
      const quiet = async (milliseconds: number): Promise<IRunResult> => {
        const actual = await session.expectNoBuild(milliseconds);
        console.log(
          "Positive watch actual quiet observation " +
            JSON.stringify({
              phase: observation,
              milliseconds,
              actualStatus: actual.status,
            }),
        );
        process.stdout.write(actual.output);
        return actual;
      };
      const next = async (
        status: number,
        marker?: string,
        first = false,
      ): Promise<IRunResult> => {
        const firstBuild = await session.nextBuild(
          first ? FIRST_BUILD_TIMEOUT : undefined,
        );
        observedCycles = 0;
        const observe = (actual: IRunResult): void => {
          const cycle = observedCycles++;
          console.log(
            "Positive watch actual observation " +
              JSON.stringify({
                phase: observation,
                cycle,
                requestedStatus: status,
                marker,
                actualStatus: actual.status,
              }),
          );
          process.stdout.write(actual.output);
          if (observedCycles > 8)
            throw new Error(
              "Watch did not settle to the requested actual cycle: " +
                status +
                " " +
                marker +
                "\n" +
                actual.output,
            );
        };
        observe(firstBuild);
        const trailing = await session.settle(undefined, observe);
        return trailing.at(-1) ?? firstBuild;
      };
      const baseline = await next(
        authored[0].initialStatus ?? 0,
        undefined,
        true,
      );
      let previous = authored[0].props;
      for (const phase of authored) {
        const localRoot = owned.directory;
        const outsideRoot = owned.workspace;
        const originals = new Map<string, string | undefined>();
        const remember = (file: string): void => {
          if (!originals.has(file))
            originals.set(
              file,
              fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined,
            );
        };
        const write = (
          relative: string,
          bytes: string,
          outside = false,
        ): void => {
          EvidenceProcessOwnership.assertAvailable(owned.directory);
          const file = path.join(outside ? outsideRoot : localRoot, relative);
          remember(file);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, bytes, "utf8");
        };
        const remove = (relative: string, outside = false): void => {
          EvidenceProcessOwnership.assertAvailable(owned.directory);
          const file = path.join(outside ? outsideRoot : localRoot, relative);
          remember(file);
          fs.unlinkSync(file);
        };
        try {
          let phaseBaseline = baseline;
          if (phase !== authored[0]) {
            observation = phase.props.name + " activation baseline";
            const started =
              phase.props.name === "positive-alpha"
                ? session.nextBuildStarted()
                : undefined;
            activate(owned, previous, phase.props);
            previous = phase.props;
            if (started !== undefined) {
              await started;
              // Force a second config decision after the first reload starts.
              // The settled baseline must belong to its final resident host.
              fs.appendFileSync(
                path.join(localRoot, "tsconfig.json"),
                "\n",
                "utf8",
              );
            }
            phaseBaseline = await next(
              phase.initialStatus ?? 0,
              undefined,
              phase.initialStatus === 2 ||
                phase.props.name === "positive-alpha",
            );
            if (started !== undefined)
              check(() =>
                assert.ok(
                  observedCycles >= 2,
                  "A config write after reload starts must finish its own reload before the phase baseline.",
                ),
              );
          }
          for (const external of Object.keys(
            phase.props.workspaceFiles ?? {},
          )) {
            const physical = fs.realpathSync.native(
              path.join(owned.workspace, external),
            );
            check(() =>
              assert.ok(
                !physical.startsWith(
                  fs.realpathSync.native(owned.directory) + path.sep,
                ),
                "An external fixture must remain physically outside the compiler project: " +
                  physical,
              ),
            );
          }
          check(() =>
            assertStatus(
              phaseBaseline,
              phase.initialStatus ?? 0,
              "The original watch inputs must have their authored initial verdict: " +
                phase.props.name,
            ),
          );
          if (phase.props.name === "positive-alpha")
            check(() =>
              assert.ok(
                phaseBaseline.output.match(
                  /@ttsc\/lint resident check: pid=(\d+) programLoads=(\d+)/,
                ) !== null,
                "The Alpha baseline must report the real resident PID and Program-load count.",
              ),
            );
          console.log(
            "Positive watch " +
              phase.props.name +
              " resident: " +
              phaseBaseline.output.match(
                /@ttsc\/lint resident check: pid=\d+ programLoads=\d+/,
              )?.[0],
          );
          const context: positiveWatchCases.Context = {
            project: owned,
            localRoot,
            outsideRoot,
            library,
            baseline: phaseBaseline,
            write,
            remove,
            next,
            quiet,
            check,
          };
          for (const mutate of phase.cases) {
            const started = performance.now();
            observation = phase.props.name + " " + mutate.name + " mutation";
            const before = failures.length;
            try {
              await mutate(context);
            } catch (error) {
              failures.push(
                new Error(mutate.name + " phase failed", { cause: error }),
              );
            }
            if (mutate !== positiveWatchCases.caches) {
              try {
                let changed = false;
                for (const [file, bytes] of originals)
                  if (
                    bytes === undefined
                      ? fs.existsSync(file)
                      : !fs.existsSync(file) ||
                        fs.readFileSync(file, "utf8") !== bytes
                  ) {
                    EvidenceProcessOwnership.assertAvailable(owned.directory);
                    if (bytes === undefined) fs.unlinkSync(file);
                    else fs.writeFileSync(file, bytes, "utf8");
                    if (file !== path.join(localRoot, "README.md"))
                      changed = true;
                  }
                if (changed) {
                  observation = phase.props.name + " " + mutate.name + " reset";
                  const reset = await next(phase.initialStatus ?? 0);
                  check(() =>
                    assertStatus(
                      reset,
                      phase.initialStatus ?? 0,
                      "Original bytes or absence must restore the actual graph.",
                    ),
                  );
                }
              } catch (error) {
                failures.push(
                  new Error(mutate.name + " reset failed", { cause: error }),
                );
              }
            }
            console.log(
              "Positive watch " +
                mutate.name +
                ": " +
                (failures.length === before ? "PASS" : "FAILED") +
                ` (${(performance.now() - started).toFixed(1)} ms)`,
            );
          }
        } catch (error) {
          failures.push(
            new Error(phase.props.name + " preparation failed", {
              cause: error,
            }),
          );
        }
      }
    } catch (error) {
      failures.push(error);
    } finally {
      try {
        await watcher?.close();
      } catch (error) {
        failures.push(error);
      }
      try {
        if (project && linked === undefined) {
          project.cleanup();
          assert.ok(
            !fs.existsSync(project.workspace),
            "The owned positive-watch workspace must be removed after process closure.",
          );
          console.log("Positive watch cleanup removed: " + project.workspace);
        }
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(
        failures,
        "Positive Evidence phases and cleanup failed.",
      );
  }
}

/**
 * Replaces only recorded authored files, retaining original phase Program
 * roots.
 */
function activate(
  project: ITtscEvidenceProject,
  previous: ICreateProjectProps,
  next: ICreateProjectProps,
): void {
  EvidenceProcessOwnership.assertAvailable(project.directory);
  const replace = (
    root: string,
    before: Record<string, string>,
    after: Record<string, string>,
  ): void => {
    for (const relative of Object.keys(before))
      if (!Object.hasOwn(after, relative)) {
        const file = path.join(root, relative);
        if (fs.existsSync(file)) fs.unlinkSync(file);
      }
    for (const [relative, bytes] of Object.entries(after)) {
      const file = path.join(root, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes, "utf8");
    }
  };
  replace(project.directory, previous.files, next.files);
  replace(
    project.workspace,
    previous.workspaceFiles ?? {},
    next.workspaceFiles ?? {},
  );
  const configurationFile = path.join(project.directory, "tsconfig.json");
  const configuration = JSON.parse(
    fs.readFileSync(configurationFile, "utf8"),
  ) as { include: readonly string[] };
  const include = next.include ?? ["src", "lint.config.ts"];
  if (JSON.stringify(configuration.include) !== JSON.stringify(include)) {
    configuration.include = include;
    fs.writeFileSync(
      configurationFile,
      JSON.stringify(configuration, null, 2),
      "utf8",
    );
  }
  fs.writeFileSync(
    path.join(project.directory, "lint.config.ts"),
    next.lintConfig,
    "utf8",
  );
}

interface IWatchScene {
  readonly props: ICreateProjectProps;
  readonly initialStatus?: 0 | 2;
  readonly cases: readonly ((
    context: positiveWatchCases.Context,
  ) => Promise<void>)[];
}

/** Original source, compiler and reference populations for each watch phase. */
function watchScenes(
  linked?: Parameters<typeof PositiveWatchBatch.run>[1],
): [IWatchScene, ...IWatchScene[]] {
  const graph = (
    claims: readonly unknown[],
    typing: "plain" | "consumer" | "graph" = "plain",
  ): string =>
    [
      ...(typing === "plain"
        ? ['import evidence from "@ttsc/evidence";']
        : [
            'import type { ITtscLintConfig } from "@ttsc/lint";',
            typing === "graph"
              ? 'import { evidence, type ITtscEvidenceGraphConfig } from "@ttsc/evidence";'
              : 'import { evidence } from "@ttsc/evidence";',
          ]),
      ...(typing === "graph"
        ? [
            "const graph: ITtscEvidenceGraphConfig = { claims: " +
              JSON.stringify(claims) +
              " };",
          ]
        : []),
      'export default { plugins: { evidence }, rules: { "evidence/graph": ["error", ' +
        (typing === "graph"
          ? "graph"
          : "{ claims: " + JSON.stringify(claims) + " }") +
        "] } }" +
        (typing === "plain" ? ";" : " satisfies ITtscLintConfig;"),
      "",
    ].join("\n");
  const members =
    "/** @evidence POST:/members Creates members through the declared API operation. */\nexport interface IMemberCreation {}\n";
  const swaggerClaim = {
    type: "typescript",
    files: ["src/members.ts"],
    symbol: "type",
    reference: { type: "swagger", file: "api/swagger.json" },
  };
  return [
    {
      props: {
        name: "positive-swagger-generated",
        lintConfig: graph([{ ...swaggerClaim, files: ["src/**/*.ts"] }]),
        files: { "src/members.ts": members },
      },
      initialStatus: 2,
      cases: [positiveWatchCases.generatedSwagger],
    },
    {
      props: {
        name: "positive-markdown-life",
        lintConfig: graph([
          {
            type: "typescript",
            files: ["src/**/*.ts"],
            symbol: "type",
            reference: {
              type: "markdown",
              files: ["docs/**/*.md"],
              symbol: "h2",
            },
          },
        ]),
        files: {
          "docs/.keep": "",
          "src/implementation.ts": "export interface Implementation {}\n",
        },
      },
      initialStatus: 2,
      cases: [positiveWatchCases.markdownLife],
    },
    {
      props: {
        name: "positive-documented-config",
        include: ["src"],
        lintConfig: documentedConfig("symbols"),
        files: FixtureFiles.read("evidence/PositiveWatchBatch/inputs-1"),
      },
      initialStatus: 2,
      cases: [positiveWatchCases.documentedConfig],
    },
    {
      props: {
        name: "positive-review-expiry",
        lintConfig: graph(
          [
            {
              type: "typescript",
              files: ["src/**"],
              symbol: "type",
              reference: {
                type: "markdown",
                files: ["docs/**/*.md"],
                symbol: "h2",
                requireReview: true,
              },
            },
          ],
          "graph",
        ),
        files: FixtureFiles.read("evidence/PositiveWatchBatch/inputs-2"),
      },
      initialStatus: 2,
      cases: [positiveWatchCases.reviewExpiry],
    },
    {
      props: {
        name: "positive-alpha",
        lintConfig:
          linked?.alpha.lintConfig ??
          graph([
            {
              type: "typescript",
              files: ["src/**/*.ts"],
              symbol: "type",
              reference: {
                type: "markdown",
                files: ["docs/**/*.md"],
                symbol: "h2",
              },
            },
          ]),
        files: {
          ...linked?.alpha.files,
          "README.md": "# Fixture\n",
          "docs/spec.md": positiveWatchCases.alpha,
          "src/implementation.ts":
            "/** @evidence docs/spec.md#alpha Implements the current specification section. */\nexport interface Implementation {}\n",
        },
        workspaceFiles: linked?.alpha.workspaceFiles,
      },
      cases: [
        positiveWatchCases.markdown,
        positiveWatchCases.cold,
        ...(linked === undefined ? [] : [linked.examine]),
      ],
    },
    {
      props: {
        name: "positive-swagger",
        lintConfig: graph([{ ...swaggerClaim, files: ["src/**/*.ts"] }]),
        files: {
          "api/swagger.json": positiveWatchCases.swagger(["post"]),
          "src/members.ts": members,
        },
      },
      cases: [positiveWatchCases.swaggerRefresh],
    },
    ...(linked === undefined
      ? ([
          {
            props: {
              name: "positive-outside",
              lintConfig: graph([
                {
                  type: "typescript",
                  files: ["src/**/*.ts"],
                  symbol: "type",
                  reference: [
                    {
                      type: "markdown",
                      root: "../docs",
                      files: ["requirements/**"],
                      symbol: "h2",
                    },
                    { type: "swagger", file: "../contracts/swagger.json" },
                  ],
                },
              ]),
              files: FixtureFiles.read("evidence/PositiveWatchBatch/inputs-3"),
              workspaceFiles: {
                "docs/requirements/pricing.md":
                  "## Discount Policy {#discounts}\n",
                "contracts/swagger.json": positiveWatchCases.swagger(
                  ["post"],
                  "/members",
                  true,
                ),
              },
            },
            cases: [positiveWatchCases.outside],
          },
        ] satisfies readonly IWatchScene[])
      : []),
    {
      props: {
        name: "positive-code-link",
        lintConfig: graph(
          [
            {
              type: "markdown",
              files: ["review.md"],
              symbol: "h2",
              reference: {
                type: "typescript",
                root: "../api",
                files: ["*.ts"],
                symbol: "property",
              },
            },
          ],
          "consumer",
        ),
        files: FixtureFiles.read("evidence/PositiveWatchBatch/inputs-4"),
        workspaceFiles: FixtureFiles.read(
          "evidence/PositiveWatchBatch/inputs-5",
        ),
      },
      cases: [positiveWatchCases.codeLink],
    },
    {
      props: {
        name: "positive-staged",
        include: ["src"],
        lintConfig: graph(
          [
            {
              type: "typescript",
              name: "Staged",
              disabled: true,
              files: ["src/staged.ts"],
              symbol: "type",
              reference: {
                type: "markdown",
                files: ["missing-docs/**/*.md"],
                symbol: "h2",
              },
            },
            {
              type: "typescript",
              name: "Live",
              files: ["src/live.ts"],
              symbol: "type",
              reference: {
                type: "markdown",
                files: ["docs/live.md"],
                symbol: "h2",
              },
            },
          ],
          "graph",
        ).replace('"disabled":true', "disabled: true"),
        files: FixtureFiles.read("evidence/PositiveWatchBatch/inputs-6"),
      },
      cases: [positiveWatchCases.staged],
    },
    {
      props: {
        name: "positive-cache",
        lintConfig: graph([
          {
            type: "typescript",
            files: ["src/sale.ts"],
            symbol: "type",
            reference: { type: "prisma", files: ["prisma/**/*.prisma"] },
          },
          swaggerClaim,
        ]),
        files: {
          "prisma/schema.prisma": positiveWatchCases.schema(["Sale"]),
          "src/sale.ts":
            "/** @evidence prisma:Sale This contract materializes the sale row. */\nexport interface ISale {}\n",
          "api/swagger.json": positiveWatchCases.swagger(
            ["post"],
            positiveWatchCases.cacheSwaggerOperation,
          ),
          "src/members.ts": members.replace(
            "POST:/members",
            `POST:${positiveWatchCases.cacheSwaggerOperation}`,
          ),
          "src/unrelated.ts": "export const version = 1;\n",
        },
      },
      cases: [positiveWatchCases.caches],
    },
  ];
}

/** Preserves the original untyped documented option and covered claim inputs. */
function documentedConfig(key: "symbol" | "symbols"): string {
  return [
    'import { evidence } from "@ttsc/evidence";',
    "",
    "export default {",
    '  plugins: { "evidence": evidence },',
    "  rules: {",
    '    "evidence/graph": ["error", { claims: [{',
    '      type: "typescript",',
    '      files: ["src/claim.ts"],',
    '      symbol: "type",',
    '      reference: { type: "markdown", files: ["docs/spec.md"], symbol: "h2" },',
    "    }] }],",
    `    "evidence/documented": ["error", { ${key}: "type" }],`,
    "  },",
    "};",
    "",
  ].join("\n");
}
