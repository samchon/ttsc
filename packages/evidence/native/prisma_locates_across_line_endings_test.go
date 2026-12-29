package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies CRLF input reports the same lines as LF input.
 *
 * The plugin is developed on Windows and consumed on both, and a schema
 * committed with CRLF is ordinary. A scan that kept the carriage return would
 * still count lines correctly, so the failure would not be a wrong line but a
 * name that never matches — every unit silently falling back to a file-level
 * location on exactly one platform's checkout.
 *
 *  1. Scan one schema twice, with LF and with CRLF.
 *  2. Assert the two answer identically, with the model at line 1 and its field at line 2.
 *
 * @evidence contracts/testing.md#behavioral-verification scanPrismaFile must locate Sale at line 1 and Sale.id at line 2 in the LF and the CRLF copy, and return identical indexes for both.
 * @evidence contracts/testing.md#independent-expectations The two lines are authored. Only the line endings differ between the copies.
 * @evidence contracts/testing.md#distinguishing-cases A scan that kept the carriage return would lose the names in the CRLF copy alone, and one that located nothing would fail both.
 * @evidence contracts/testing.md#execution-ownership TestPrismaLocatesAcrossLineEndings is one native Go unit entry in this file. The repository runner selects it in its unit population and calls the rule/parser/cache owner in the shared Go test process; authored inventories or fixture files establish inputs without installing a consumer or starting a product host.
 */
func TestPrismaLocatesAcrossLineEndings(t *testing.T) {
  schema := "model Sale {\n  id String @id\n}\n"
  unix := prismaLocationsOf(schema)
  windows := prismaLocationsOf(strings.ReplaceAll(schema, "\n", "\r\n"))
  for _, locations := range []map[string]prismaLocation{unix, windows} {
    assertPrismaLine(t, locations, "Sale", 1)
    assertPrismaLine(t, locations, "Sale.id", 2)
  }
  if len(unix) != len(windows) {
    t.Errorf("CRLF located %v, LF located %v", prismaLocationKeys(windows), prismaLocationKeys(unix))
  }
  for key, location := range unix {
    if windows[key] != location {
      t.Errorf("%q located at %+v under CRLF, %+v under LF", key, windows[key], location)
    }
  }
}
