"use client";

import { useMemo } from "react";

import type { ITtscWebsiteBenchmarkGraph } from "../../../structures/ITtscWebsiteBenchmarkGraph";
import createTtscWebsiteBenchmarkLoader from "../createTtscWebsiteBenchmarkLoader";
import useTtscWebsiteBenchmarkResource from "../useTtscWebsiteBenchmarkResource";
import TtscWebsiteBenchmarkGraphData from "./TtscWebsiteBenchmarkGraphData";

const loadReport =
  createTtscWebsiteBenchmarkLoader<ITtscWebsiteBenchmarkGraph.Report>(
    "/benchmark/graph.json",
  );

/** Reads the published report of the graph benchmark, grouped by its prompts. */
export default function useTtscWebsiteBenchmarkGraphData() {
  const { data: report, error } = useTtscWebsiteBenchmarkResource(loadReport);

  const modes = useMemo(() => {
    if (!report) return [];
    const groups = TtscWebsiteBenchmarkGraphData.buildProjectGroups(
      report.agent?.cells ?? [],
    );
    return TtscWebsiteBenchmarkGraphData.buildPromptModeGroups(groups);
  }, [report]);

  return {
    report,
    loading: !report && !error,
    error,
    commonMode: modes.find((mode) => mode.id === "common"),
    dedicatedMode: modes.find((mode) => mode.id === "dedicated"),
  };
}
