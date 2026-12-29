package evidence

import (
  "encoding/json"
  "testing"
)

/**
 * Verifies a package reference needs no selector.
 *
 * A local reference needs `files`, which
 * TestConfigurationNamesEveryMalformedValue requires. A package names its own
 * declaration entry, so asking the consumer for one would repeat the manifest.
 *
 *  1. Configure a package reference with neither selector.
 *  2. Decode the configuration.
 *  3. Assert it is accepted.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual decodeGraphConfig and decoded native model are evaluated; this case asserts a package reference without a local selector is accepted as the adjacent negative twin of local reference omission.
 *
 * @evidence contracts/testing.md#independent-expectations The public package reference may use its package declaration entry when files is omitted. A clean decode admits that declared package shape; the local omission rejection is the adjacent negative case.
 *
 * @evidence contracts/testing.md#distinguishing-cases A package reference without a local selector is accepted as the adjacent negative twin of local reference omission.
 *
 * @evidence contracts/testing.md#execution-ownership TestEvidenceSemanticConfigurationAcceptsAPackageReferenceWithNoSelector is a Go unit entry in the native test process; it decodes one in-memory JSON configuration with decodeGraphConfig, with no filesystem, package installation, artifact build or product host, and has a single case with no table.
 */
func TestEvidenceSemanticConfigurationAcceptsAPackageReferenceWithNoSelector(t *testing.T) {
  _, problems := decodeGraphConfig(json.RawMessage(`{"claims":[{
    "type":"typescript",
    "files":["src/**"],
    "reference":{"type":"typescript","package":"@org/api"}
  }]}`))
  if len(problems) != 0 {
    t.Fatalf("a package reference should need no selector, got:\n%v", problems)
  }
}
