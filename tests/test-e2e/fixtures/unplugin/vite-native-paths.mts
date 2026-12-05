import assert from "node:assert/strict";

import { case_vite_native_paths } from "../../src/boundaries/case_vite_native_paths";

const directory = process.argv[2];
assert.ok(directory);
process.chdir(directory);
await case_vite_native_paths.run(process.argv[3] === "tsgo-7.1");
