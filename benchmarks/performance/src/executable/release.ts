#!/usr/bin/env node

import { TtscBenchmarkPerformanceRelease } from "../TtscBenchmarkPerformanceRelease.ts";

await TtscBenchmarkPerformanceRelease.main(process.argv.slice(2));
