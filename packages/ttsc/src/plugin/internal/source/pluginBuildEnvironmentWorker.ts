import { parentPort } from "node:worker_threads";

import {
  type PluginBuildEnvironmentWorkerRequest,
  handlePluginBuildEnvironmentWorkerRequest,
} from "./handlePluginBuildEnvironmentWorkerRequest";

/** Observe one requested native toolchain environment on the exclusive worker. */
parentPort?.on("message", (request: PluginBuildEnvironmentWorkerRequest) => {
  parentPort!.postMessage(handlePluginBuildEnvironmentWorkerRequest(request));
});
