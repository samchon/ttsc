package evidence

import "testing"

/**
 * Verifies a specifier is split into the package that owns it and the subpath
 * that the manifest maps.
 *
 * A scope is part of the package's name. A specifier without a package names
 * none, so that no manifest above the project answers for it.
 *
 * 1. Split plain and scoped names, with and without a subpath.
 * 2. Split a specifier that starts with a slash, an empty one and a lone scope.
 *
 * @evidence contracts/testing.md#behavioral-verification splitPackageSpecifier answers for each row, and both results are compared.
 * @evidence contracts/testing.md#independent-expectations The rows state the package and the subpath as literals.
 * @evidence contracts/testing.md#distinguishing-cases A scope with a name stands beside one without, and a deep subpath beside none.
 * @evidence contracts/testing.md#execution-ownership TestAPackageSpecifierNamesItsPackageAndItsSubpath is a Go unit entry over strings.
 */
func TestAPackageSpecifierNamesItsPackageAndItsSubpath(t *testing.T) {
  for _, row := range [][3]string{
    {"sdk", "sdk", ""},
    {"sdk/lib/index.js", "sdk", "./lib/index.js"},
    {"@org/sdk", "@org/sdk", ""},
    {"@org/sdk/lib", "@org/sdk", "./lib"},
    {"@org", "", ""},
    {"/sdk", "", ""},
    {"", "", ""},
  } {
    if name, subpath := splitPackageSpecifier(row[0]); name != row[1] || subpath != row[2] {
      t.Errorf("%q names %q and %q, want %q and %q", row[0], name, subpath, row[1], row[2])
    }
  }
}
