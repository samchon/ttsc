import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TestExecutor } from "../tests/utils/src/TestExecutor.ts";

// One pool serves every unit package, so a package with few cases leaves no
// worker idle. E2E has its own entry and cells.
const tests = fileURLToPath(new URL("../tests/", import.meta.url));
await TestExecutor.main(
  fs
    .readdirSync(tests)
    .filter((name) => name.startsWith("test-") && name !== "test-e2e")
    .map((name) => path.join(tests, name))
    .map((directory) => ({
      directory,
      location: path.join(directory, "src", "features"),
    })),
);
