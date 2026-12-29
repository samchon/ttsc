/** One comparison of the published ttsc with the checkout, as it is reported. */
export interface ITtscBenchmarkPerformanceRelease {
  /** The one version that the run measured. Absent for a paired comparison. */
  variant?: ITtscBenchmarkPerformanceRelease.Variant;

  /** Lane whose measures the comparison holds. */
  lane: ITtscBenchmarkPerformanceRelease.Lane;

  /** Operating system and processor, such as `linux-x64`. */
  platform: string;

  /** Number of logical processors of the machine. */
  processors: number;

  /** First reported CPU model per installation, absent in older reports. */
  cpuModels?: Partial<Record<ITtscBenchmarkPerformanceRelease.Variant, string>>;

  /** Published version for the comparison, as its installed manifest names it. */
  release: string;

  /** Commit of the measured checkout. */
  candidate: string;

  /** Measures in the order in which they were first recorded. */
  measures: ITtscBenchmarkPerformanceRelease.IMeasure[];

  /** One process breakdown per observed watch edit turn, absent otherwise. */
  editPeaks?: ITtscBenchmarkPerformanceRelease.IEditPeak[];
}

/** Types shared by the modules of the release comparison. */
export namespace ITtscBenchmarkPerformanceRelease {
  /** A process table selected at a peak or an idle checkpoint. */
  export interface IReading {
    /** Work in progress at the sample, empty outside watch edits. */
    phase: string;

    /** Resident memory of the process tree in MiB. */
    total: number;

    /** Resident memory of the root process in MiB, zero after it exits. */
    launcher: number;

    /** Resident memory of all other tree members in the same sample in MiB. */
    descendants: number;

    /** One row per descendant, absent without a pre-edit sample. */
    processes?: IProcessMemory[];
  }

  /** A descendant present in the selected process table. */
  export interface IProcessMemory {
    /** Sanitized command name, "unknown" if unavailable. */
    command: string;

    /** Resident memory in the selected sample in MiB. */
    resident: number;

    /** Resident memory in MiB before edits, absent for a new process. */
    before?: number;
  }

  /** Peak of one watch edit turn, tagged for the paired report. */
  export interface IEditPeak extends IReading {
    /** Watch project measured in this turn. */
    kind: Kind;

    /** Installation that ran this turn. */
    variant: Variant;
  }

  /** Independent part of the comparison that one CI job runs. */
  export type Lane =
    | "launch"
    | "lint"
    | "watch"
    | "automovie"
    | "bundler"
    | "metro"
    | "plugin-strip"
    | "plugin-lint";

  /** Installation under test: the published packages, or those of the checkout. */
  export type Variant = "release" | "candidate";

  /**
   * Project that a command compiles. `automovie` is `packages/human` of a clone
   * of samchon/automovie, with typia, `@ttsc/lint` and `@ttsc/evidence`. The
   * others are one project and differ only in their plugin.
   */
  export type Kind = "plain" | "strip" | "lint" | "automovie";

  /** One edit that a watch session has to report. */
  export interface IChange {
    /** Edited source file, relative to the project. */
    file: string;

    /** What the edit appends to the original text of the file. */
    addition: string;

    /** Whether the edit makes the file have the type error TS2322. */
    error: boolean;
  }

  /** Unit of a measure. Smaller is better for both. */
  export type Unit = "ms" | "MiB";

  /** Whether the candidate differs from the release beyond the spread. */
  export type Verdict = "better" | "equal" | "worse";

  /** Samples of one quantity for both variants. */
  export interface IMeasure {
    /** What was measured, unique within its lane. */
    name: string;

    /** Unit of every sample. */
    unit: Unit;

    /** Samples of each variant, in the order in which they were taken. */
    samples: Record<Variant, number[]>;

    /** Elapsed ms through the last write, in sample order for burst totals. */
    writeSpans?: Partial<Record<Variant, number[]>>;
  }

  /** Middle half of a sample list. */
  export interface ISpread {
    /** First quartile, in the unit of the samples. */
    low: number;

    /** Median, in the unit of the samples. */
    median: number;

    /** Third quartile, in the unit of the samples. */
    high: number;
  }

  /** Answer of one finished command. */
  export interface IRun {
    /** Time from the start of the process to its end, in milliseconds. */
    wall: number;

    /**
     * Largest resident memory of the process and its descendants, in MiB, or on
     * macOS their physical footprint. It is undefined for a command that ran
     * without observation, or that ended before its memory was read. It ends
     * when the command says it is idle.
     */
    peak: number | undefined;

    /** Process split at the launch peak in MiB, absent on timing turns. */
    breakdown?: IReading;

    /**
     * Resident memory of those processes that are not Node's, when the command
     * said it was idle, in MiB. It is undefined for a command that never says
     * so.
     */
    native?: number;

    /** Standard output. */
    stdout: string;
  }

  /** What a bundler or Metro child process reports. */
  export interface IHostResult {
    /** Durations by measure, in milliseconds. */
    times: Record<string, number[]>;

    /**
     * Memory that the JavaScript still uses at the end, after a collection, in
     * MiB. A role that ends with its work leaves it out.
     */
    used?: number;
  }
}
