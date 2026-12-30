/**
 * Shared helpers for tests that exercise plugin loading. Re-exports
 * `loadProjectPlugins` so feature files can call it directly without encoding
 * package-relative import paths.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { loadProjectPlugins } from "../../../../../../packages/ttsc/lib/plugin/internal/load/loadProjectPlugins.js";

export { assert, fs, loadProjectPlugins, path };
