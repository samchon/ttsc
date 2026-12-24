import assert from "node:assert/strict";
import path from "node:path";

import type { ResidentCheckProcessOptions } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessOptions";
import type { ResidentCheckProcessPool } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies a watch session asks the shared pool only for a check host that
 * serves several projects, and has the pool start every other host.
 *
 * A host of one project that is shared would answer from another project's
 * Program, and one that could be shared loads its binary for each project.
 *
 * 1. Offer a pool that serves the project already: every host is started once, by
 *    the pool and with the verb of its stage.
 * 2. Compare what the pool was asked for: the sharing check host alone, with its
 *    binary, name and compiler as identity, and the project's arguments.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs one emitting cycle against a recorded pool; what it asks of the pool and what it starts are observed.
 * @evidence contracts/testing.md#independent-expectations Which host is shared follows from the authored capabilities, and the identity names the authored binary and compiler.
 * @evidence contracts/testing.md#distinguishing-cases A check host that serves several projects, one that does not, and an emitting host that declares it too.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no host, compiler or plugin build starts.
 */
export async function test_watch_session_shares_only_hosts_that_serve_several_projects(): Promise<void> {
  const { audit, compile, compiler, lint, open } = authorWatchHosts();
  const taken: {
    key: string | undefined;
    options: ResidentCheckProcessOptions;
    project: readonly string[];
  }[] = [];
  const pool: Pick<ResidentCheckProcessPool, "acquire"> = {
    // The pool's process serves this project already.
    acquire: (key, options, project) => {
      taken.push({ key, options, project });
      return undefined;
    },
  };
  const shares = <T extends ITtscLoadedNativePlugin>(host: T): T => ({
    ...host,
    capabilities: { ...host.capabilities, residentCheckProjects: true },
  });
  const watch = open([shares(lint), audit, shares(compile)], pool);
  try {
    // 1.
    await watch.cycle({}, { emit: true });
    assert.deepEqual(
      watch.starts.map(({ args, binary }) => [path.basename(binary), args[0]]),
      [
        ["lint", "check-serve"],
        ["audit", "check-serve"],
        ["compile", "build-serve"],
      ],
    );

    // 2.
    assert.equal(taken.length, 1);
    const [{ key, options, project }] = taken as [(typeof taken)[0]];
    assert.equal(options, watch.starts[0]);
    assert.deepEqual(project, options.args.slice(1));
    const [executable, , name, env] = JSON.parse(key!) as [
      string,
      unknown,
      string,
      [string, string][],
    ];
    assert.deepEqual([executable, name], [lint.binary, "lint"]);
    assert.equal(new Map(env).get("TTSC_TSGO_BINARY"), compiler);
  } finally {
    await watch.session.close();
  }
}
