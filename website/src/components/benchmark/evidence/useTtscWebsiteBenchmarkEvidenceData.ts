"use client";

import type { ITtscWebsiteBenchmarkEvidence } from "../../../structures/ITtscWebsiteBenchmarkEvidence";
import createTtscWebsiteBenchmarkLoader from "../createTtscWebsiteBenchmarkLoader";
import useTtscWebsiteBenchmarkResource from "../useTtscWebsiteBenchmarkResource";

const loadReport =
  createTtscWebsiteBenchmarkLoader<ITtscWebsiteBenchmarkEvidence.Report>(
    "/benchmark/evidence.json",
  );

/**
 * Coverage is optional, so its absence is an answer.
 *
 * The figure is counted by hand from a completed Plain workspace, so a cohort
 * can be published before anyone has read one. Treating its absence as an error
 * would take down the spend charts, which do not depend on it.
 */
const loadCoverage =
  createTtscWebsiteBenchmarkLoader<ITtscWebsiteBenchmarkEvidence.CoverageReport | null>(
    "/benchmark/evidence-coverage.json",
    { value: null },
  );

/** Reads the published Evidence report, and its coverage when there is one. */
export default function useTtscWebsiteBenchmarkEvidenceData() {
  const { data: report, error } = useTtscWebsiteBenchmarkResource(loadReport);
  const { data: coverage, error: coverageError } =
    useTtscWebsiteBenchmarkResource(loadCoverage);
  return { report, coverage, loading: !report && !error, error, coverageError };
}
