#!/usr/bin/env node

import { launchGraph } from "./internal/launchGraph";

launchGraph(process.argv.slice(2));
