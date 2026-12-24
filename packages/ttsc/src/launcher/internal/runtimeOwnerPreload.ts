import { claimInheritedRuntimeRun } from "./runtime/claimInheritedRuntimeRun";

// The first preload of every process of a ttsx run.
claimInheritedRuntimeRun(process.env, process.ppid);
