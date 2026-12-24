#!/usr/bin/env node

import { TtscBenchmarkPerformanceReleaseHost } from "../TtscBenchmarkPerformanceReleaseHost.ts";

await TtscBenchmarkPerformanceReleaseHost.main(process.argv.slice(2));
