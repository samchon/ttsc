import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ProcessOwnedDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessOwnedDirectory";
import { RuntimeDependencyPrebuild } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeDependencyPrebuild";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredLauncherProject } from "../../internal/AuthoredLauncherProject";
import { AuthoredLauncherSystem } from "../../internal/AuthoredLauncherSystem";

/**
 * Verifies a project that the last program loaded is built by a worker beside
 * the next compile of the entry, and that the worker ends with the run.
 *
 * Built only when the program asks, each project would add its whole compile to
 * the start. A worker that outlives its run writes into a folder that is being
 * removed.
 *
 * 1. Run a program that notes a project, then again without an edit.
 * 2. Edit the entry, and read the command and the environment of the worker.
 * 3. End a run before its program, by a failed compile and by a signal.
 *
 * @evidence contracts/testing.md#behavioral-verification The production launcher notes, starts and stops over real files; the operating system is authored and records each request.
 * @evidence contracts/testing.md#independent-expectations The worker's arguments and variables are written out. All others must equal those of the program, because both look their builds up by them.
 * @evidence contracts/testing.md#distinguishing-cases A first run, a stored one, a compiling one and two that end early differ in the workers that they start and stop.
 * @evidence contracts/testing.md#execution-ownership Every row owns a temporary project and starts no process.
 */
export async function test_a_noted_dependency_is_built_beside_its_entry(): Promise<void> {
  const ledger = new TestFailureLedger();
  const noting = (project: AuthoredLauncherProject) =>
    new AuthoredLauncherSystem((request) => {
      RuntimeDependencyPrebuild.note(
        request.options.env!.TTSX_RUNTIME_RUN_DIR!,
        project.at("dep/tsconfig.json"),
      );
      return { code: 0 };
    });
  /** A project whose last program noted its dependency. */
  const noted = async (): Promise<AuthoredLauncherProject> => {
    const project = new AuthoredLauncherProject();
    project.write("dep/tsconfig.json", {});
    const system = noting(project);
    assert.deepEqual(await project.run(system), { code: 0, compiles: 1 });
    assert.deepEqual(system.workers, [], "nothing was noted before");
    return project;
  };

  await ledger.rowAsync("a stored run", async () => {
    const project = await noted();
    const system = noting(project);
    assert.deepEqual(await project.run(system), { code: 0, compiles: 0 });
    assert.deepEqual(system.workers, [], "a stored run starts no worker");
  });
  await ledger.rowAsync("an edited entry", async () => {
    const project = await noted();
    // A stored run in between notes the same.
    await project.run(noting(project));
    project.edit();
    const system = new AuthoredLauncherSystem();
    assert.deepEqual(await project.run(system), { code: 0, compiles: 1 });
    assert.equal(system.workers.length, 1);
    const [worker] = system.workers;
    assert.deepEqual(worker!.args.slice(1), [
      String(process.pid),
      project.at("dep/tsconfig.json"),
    ]);
    const {
      TTSX_RUNTIME_MANIFEST: manifest,
      TTSX_RUNTIME_PREBUILD: prebuild,
      ...shared
    } = worker!.options.env!;
    const { TTSX_RUNTIME_MANIFEST: _, ...given } =
      system.programs[0]!.options.env!;
    assert.equal(prebuild, "1");
    assert.equal(
      manifest,
      path.join(given.TTSX_RUNTIME_RUN_DIR!, "prebuild-manifest.json"),
    );
    assert.deepEqual(shared, given, "a worker keys as its program does");
  });
  // A worker owns the run it builds in, so a run that ends before its program
  // stops the worker first and removes the directory after it.
  for (const failing of [true, false])
    await ledger.rowAsync(
      failing ? "a failed compile" : "a signal during the compile",
      async () => {
        const project = await noted();
        project.edit();
        const ended = new AuthoredLauncherSystem();
        let directory = "";
        ended.worker = (request, child) => {
          directory = request.options.env!.TTSX_RUNTIME_RUN_DIR!;
          ProcessOwnedDirectory.admit(directory, process.ppid);
          child.once("close", () =>
            ProcessOwnedDirectory.relinquish(directory, process.ppid),
          );
        };
        project.compiler.interfere = (reply) => {
          if (failing) return { status: 1, stderr: "broken\n" };
          ended.receive("SIGINT");
          return reply;
        };
        assert.equal((await project.run(ended)).code, failing ? 2 : 1);
        assert.deepEqual(ended.programs, []);
        assert.deepEqual(
          ended.workers.map((request) => ended.childOf(request).signals),
          [["SIGKILL"]],
        );
        assert.notEqual(directory, "");
        assert.equal(fs.existsSync(directory), false);
      },
    );
  ledger.throwIfFailed("dependencies built beside an entry");
}
