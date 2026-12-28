import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { systemRuntimeRunCanChange } from "../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * A runtime cache with one run, whose producer writes `main.js` with the number
 * of its build. The requests, the saved park requests and the moves are the
 * production ones. A managed cache is the one of the system, and one that is
 * not managed belongs to a project.
 */
export class AuthoredRuntimeStore {
  /** The folder of the case, which holds the cache and the project. */
  public readonly root: string = TestProject.physicalPath(
    TestProject.tmpdir("ttsx-runtime-store-"),
  );
  public readonly project: string = path.join(this.root, "consumer");
  public readonly system: string = path.join(this.root, "runtime");
  public readonly directory: string = path.join(this.system, "runtime-builds");

  /** The run that the next requests belong to. */
  public run: string = path.join(this.system, "project", "owned-run");

  /** How many builds ran. */
  public builds: number = 0;

  public constructor(private readonly managed: boolean = true) {
    fs.mkdirSync(this.project);
    fs.mkdirSync(this.directory, { recursive: true });
  }

  /** Where the run's processes leave their park requests. */
  public get parks(): string {
    return path.join(this.run, "parks");
  }

  /** The guard of a system cache. */
  public readonly canChange = (directory: string): boolean =>
    systemRuntimeRunCanChange(directory, this.system, [this.project]);

  /** A new output folder of a worker's dependency build. */
  public worker(run: string = this.run): string {
    return path.join(
      run,
      "deps",
      "a".repeat(16),
      "gen-" + crypto.randomBytes(16).toString("hex"),
    );
  }

  /** The output folder of an entry build. */
  public entry(name: string): string {
    return path.join(this.run, "fs", name);
  }

  /** Ask for the build, and read what the request got. */
  public request(props: AuthoredRuntimeStore.IRequest = {}): {
    emitDir: string;
    text: string;
    decisions: string[];
  } {
    const { emitDir = this.worker(), delivery = "park", variant } = props;
    const output = path.join(emitDir, "main.js");
    const decisions: string[] = [];
    fs.mkdirSync(emitDir, { recursive: true });
    const { status } = RuntimeBuildCache.run({
      directory: this.directory,
      canChange: this.managed ? this.canChange : undefined,
      runDir: this.managed ? this.run : undefined,
      parkIn: delivery === "park" ? this.run : undefined,
      defer:
        delivery === "adopt"
          ? (publication) => publication.abandon()
          : undefined,
      emitDir,
      identity: () => "owned-build",
      admit: () => true,
      replay: (_result, original) => props.replay?.(original),
      environmentValue: () => variant,
      recordParked: (result) => result,
      onDecision: ({ outcome, reason }) =>
        decisions.push(reason === undefined ? outcome : `${outcome} ${reason}`),
      build: () => {
        fs.writeFileSync(output, `build ${++this.builds}`);
        return {
          status: 0,
          diagnostics: [],
          stdout: "",
          stderr: "",
          compilerObservations: {},
          environmentInputs:
            variant === undefined ? undefined : { TTSC_TEST_VARIANT: variant },
          emittedSources: { [output]: [path.join(this.project, "main.ts")] },
        };
      },
    });
    assert.equal(status, 0);
    return { emitDir, text: fs.readFileSync(output, "utf8"), decisions };
  }

  /** The request that the run saved for `emitDir`, and its file. */
  public saved(emitDir: string): {
    file: string;
    plan: RuntimeBuildCache.ParkRequest;
  } {
    for (const name of fs.readdirSync(this.parks)) {
      const file = path.join(this.parks, name);
      const plan = JSON.parse(fs.readFileSync(file, "utf8"));
      if (plan.outputs === emitDir) return { file, plan };
    }
    throw new Error(`no park request names ${emitDir}`);
  }

  /** Do the saved requests of `run`, as its owner does after the last reader. */
  public park(run: string = this.run): void {
    if (this.managed)
      RuntimeBuildCache.parkRequested(run, this.directory, this.canChange);
    else RuntimeBuildCache.parkRequested(run);
  }

  /** The script that a parked build holds. */
  public parkedText(parked: string): string {
    return fs.readFileSync(path.join(parked, "outputs", "main.js"), "utf8");
  }
}
export namespace AuthoredRuntimeStore {
  /** One request for the build. */
  export interface IRequest {
    /** Its output folder. A new one of a worker when absent. */
    emitDir?: string;

    /**
     * Who takes a build that is not stored yet: the run's owner by a saved
     * request, the request itself by a publication, or nobody after an
     * adoption.
     */
    delivery?: "park" | "publish" | "adopt";

    /** The value of the one variable that the build reads. */
    variant?: string;

    /** The moved input of the build made in a folder. None when absent. */
    replay?: (emitDir: string) => string | undefined;
  }
}
