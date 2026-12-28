import assert from "node:assert/strict";

import * as entry from "../../../../packages/graph/src/index";
import { TtscGraphSession } from "../../../../packages/graph/src/model/TtscGraphSession";
import {
  DUMP_SCHEMA_VERSION,
  loadGraph,
} from "../../../../packages/graph/src/model/loadGraph";
import { reduce } from "../../../../packages/graph/src/reduce";
import { resolveGraphBinary } from "../../../../packages/graph/src/resolveGraphBinary";
import { runGraph } from "../../../../packages/graph/src/runGraph";
import {
  RESULT_AUDIT,
  RESULT_AUDIT_DETAILS,
  RESULT_AUDIT_DETAILS_CAPPED,
  RESULT_AUDIT_ESCAPE,
  RESULT_AUDIT_SELECTION,
} from "../../../../packages/graph/src/server/resultAudit";

/**
 * Verifies the package's entry exports every public value of its owner and no
 * other one.
 *
 * A name that leaves the entry breaks every program that imports it, and one
 * that joins it by accident has to be kept from then on.
 *
 * 1. Read the names of the entry.
 * 2. Compare each with the value its owning module exports.
 *
 * @evidence contracts/testing.md#behavioral-verification The entry module itself is loaded, and each of its values must be the very object of its owner.
 * @evidence contracts/testing.md#independent-expectations The names are written out here as the package's public surface.
 * @evidence contracts/testing.md#distinguishing-cases A missing name, another value under a name and an additional name each fail the one comparison.
 * @evidence contracts/testing.md#execution-ownership The modules are loaded in this process; no installed package or program is used.
 */
export function test_graph_package_exports_its_owners_values(): void {
  // The loader adds the names under which it presents a CommonJS module.
  const {
    __esModule: _marker,
    default: _whole,
    "module.exports": _module,
    ...actual
  } = entry as Record<string, unknown>;
  assert.deepEqual(actual, {
    DUMP_SCHEMA_VERSION,
    RESULT_AUDIT,
    RESULT_AUDIT_DETAILS,
    RESULT_AUDIT_DETAILS_CAPPED,
    RESULT_AUDIT_ESCAPE,
    RESULT_AUDIT_SELECTION,
    TtscGraphSession,
    loadGraph,
    reduce,
    resolveGraphBinary,
    runGraph,
  });
}
