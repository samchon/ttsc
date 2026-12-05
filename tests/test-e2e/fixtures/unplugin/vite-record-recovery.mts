import assert from "node:assert/strict";

import { case_vite_build_record_recovery } from "../../src/boundaries/case_vite_build_record_recovery";

const directory = process.argv[2];
assert.ok(directory);
process.chdir(directory);
await case_vite_build_record_recovery.run();
