import assert from "node:assert/strict";

import { assertNativeEnvelope } from "../../src/internal/unplugin/internal/real-native-envelope/assertNativeEnvelope.ts";

const project = process.argv[2];
assert.ok(project, "an installed compiler project must be supplied");
await assertNativeEnvelope(project);
