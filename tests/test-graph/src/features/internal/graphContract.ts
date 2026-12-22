import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";

/** One session of `ttscgraph serve`, and the `dump` of the same moments. */
export interface IServeContract {
  serve: string[];
  dump: string[];
  steps: {
    name: string;
    edit?: Record<string, string | null>;
    request: string;
    response: { mode: string; changed: boolean; error?: string };
    dump?: { nodes: unknown[] };
  }[];
}

/**
 * What the lint sidecar answers, resident and by direct command. A request that
 * only a resident one takes has no command.
 */
export interface ISidecarContract {
  serve: string[];
  exchange: {
    request: string;
    command?: string[];
    reply: { result: unknown };
  }[];
}

/** The exchange `TestServeSpeaksTheSharedContract` holds the server to. */
export function serveContract(): IServeContract {
  return read("serve.json");
}

/** The exchange `TestLSPServeSpeaksTheGraphContract` holds the sidecar to. */
export function sidecarContract(): ISidecarContract {
  return read("sidecar.json");
}

function read<T>(name: string): T {
  return JSON.parse(
    fs.readFileSync(
      path.join(
        TestProject.WORKSPACE_ROOT,
        "tests",
        "test-graph",
        "contract",
        name,
      ),
      "utf8",
    ),
  );
}
