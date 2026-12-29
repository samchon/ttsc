import { ProcessTree } from "../../system/process/ProcessTree";
import { installRuntimeHooks } from "./runtime/installRuntimeHooks";

/**
 * Worker that builds dependency projects for a ttsx run while its entry project
 * builds (`RuntimeDependencyPrebuild`). The first argument is the launcher's
 * process id, which the worker follows so it ends with the launcher however the
 * launcher ends; each further argument is a project's config. The worker runs
 * under the program's environment and the run's manifest, so each build lands
 * in the run's dependency cache under the key the program asks for; a project
 * that fails to build is left for the program, which reports its failure when
 * it reaches it. The worker stores each build before it starts the next, so it
 * never holds one build's admission while waiting for another.
 */
const [owner, ...projects] = process.argv.slice(2);
ProcessTree.followOwner(Number(owner));
void (async () => {
  for (const tsconfig of projects) {
    try {
      installRuntimeHooks.prebuild(tsconfig);
      await installRuntimeHooks.publishPrebuilt();
    } catch {
      // The program builds this project itself when it reaches it.
    }
  }
})();
