import { ProcessTree } from "../../system/process/ProcessTree";
import { runRuntimeDependencyPrebuild } from "./runRuntimeDependencyPrebuild";
import { installRuntimeHooks } from "./runtime/installRuntimeHooks";

/**
 * Worker that builds dependency projects for a ttsx run while its entry project
 * builds (`RuntimeDependencyPrebuild`).
 */
const [owner, ...projects] = process.argv.slice(2);
ProcessTree.followOwner(Number(owner));
void runRuntimeDependencyPrebuild(projects, installRuntimeHooks);
