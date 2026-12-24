import { RegisteredRuntime } from "./launcher/internal/RegisteredRuntime";
import { installRuntimeHooks } from "./launcher/internal/runtime/installRuntimeHooks";

// Preloaded by `node -r ttsc/register`: the hooks ask this process's runtime
// for each TypeScript root, and its only listener is the exit event. A signal
// listener would keep an interrupted program alive (samchon/ttsc#2198).
const runtime = new RegisteredRuntime();
process.once("exit", (code) => runtime.finish(code));
installRuntimeHooks({
  prepareEntry: (filename) => runtime.prepareEntry(filename),
  onDependencyCompile: (tsconfig) => runtime.compileDependency(tsconfig),
});
