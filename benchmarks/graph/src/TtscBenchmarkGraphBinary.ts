import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TtscBenchmarkConstant } from "./TtscBenchmarkConstant.ts";
import type { TtscBenchmarkGraphStep } from "./TtscBenchmarkGraphStep.ts";

/** Builds the native program of `@ttsc/graph` from this repository. */
export namespace TtscBenchmarkGraphBinary {
  /** Where to build, and who runs the compiler. */
  export interface IProps {
    /** Directory of the program and of Go's caches, which the caller removes. */
    directory: string;

    /** Directory of the log files. */
    logDirectory: string;

    /** Runs the command. */
    step: Pick<TtscBenchmarkGraphStep, "run">;
  }

  /** Variables, home and platform by which the program is built. */
  export interface IHost {
    env: NodeJS.ProcessEnv;
    home: string;
    platform: NodeJS.Platform;
  }

  /**
   * Builds the program.
   *
   * Go gets caches of its own, so a build beside this one cannot disturb it. A
   * Go below the home of the operator wins over that of `PATH`.
   *
   * @returns Absolute path of the program.
   */
  export function build(props: IProps, host: IHost = hostOfProcess()): string {
    const caches = {
      GOCACHE: path.join(props.directory, "go-cache"),
      GOTMPDIR: path.join(props.directory, "go-tmp"),
    };
    for (const directory of Object.values(caches))
      fs.mkdirSync(directory, { recursive: true });
    const program: string = path.join(
      props.directory,
      `ttscgraph${host.platform === "win32" ? ".exe" : ""}`,
    );
    const go: string = path.join(host.home, "go-sdk", "go", "bin");
    props.step.run("go", ["build", "-o", program, "./cmd/ttscgraph"], {
      label: "go build ttscgraph",
      logBase: path.join(props.logDirectory, "go-build-ttscgraph"),
      cwd: path.join(TtscBenchmarkConstant.REPOSITORY_ROOT, "packages", "ttsc"),
      env: {
        ...caches,
        ...(fs.existsSync(go)
          ? { PATH: `${go}${path.delimiter}${host.env.PATH ?? ""}` }
          : {}),
      },
    });
    return program;
  }

  function hostOfProcess(): IHost {
    return {
      env: process.env,
      home: os.homedir(),
      platform: process.platform,
    };
  }
}
