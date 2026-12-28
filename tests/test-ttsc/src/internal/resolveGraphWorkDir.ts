import { TtscBenchmarkGraph } from "../../../../benchmarks/graph/src/TtscBenchmarkGraph.ts";

/**
 * The work folder of the graph benchmark, where `value` stands for its
 * environment variable.
 */
export const resolveGraphWorkDir = (
  repository: string,
  value?: string,
): string =>
  TtscBenchmarkGraph.resolveWorkDir(repository, {
    TTSC_GRAPH_BENCH_WORK: value,
  });
