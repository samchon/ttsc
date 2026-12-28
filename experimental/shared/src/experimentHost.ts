import cp from "node:child_process";

import type { IExperimentHost } from "./IExperimentHost.ts";

/** The machine that an experiment runs on. */
export const experimentHost: IExperimentHost = {
  environment: process.env,
  print: (stream, text) => {
    process[stream].write(text);
  },
  start: (program, args, options) => cp.spawnSync(program, args, options),
};
