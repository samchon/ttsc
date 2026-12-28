"use client";

import type { ITtscWebsiteBenchmark } from "../../structures/ITtscWebsiteBenchmark";
import createTtscWebsiteBenchmarkLoader from "./createTtscWebsiteBenchmarkLoader";
import useTtscWebsiteBenchmarkResource from "./useTtscWebsiteBenchmarkResource";

const loadReport =
  createTtscWebsiteBenchmarkLoader<ITtscWebsiteBenchmark.Report>(
    "/benchmark/performance.json",
  );

/** Reads the published report of the performance benchmark. */
export default function useTtscWebsiteBenchmarkPerformanceData() {
  const { data: report, error } = useTtscWebsiteBenchmarkResource(loadReport);
  return { report, error };
}
