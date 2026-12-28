package evidence

import (
  "runtime"
  "testing"
)

/**
 * Verifies the containment shortcut answers exactly what `filepath.Rel` would.
 *
 * `relativeProjectPath` decides which files belong to a population, and it is
 * asked once per source file per configured base on every rebuild; which is
 * why a shortcut exists at all. A shortcut that answers differently from the
 * form it stands in for does not make the rule faster, it makes the population
 * different, and a file admitted or dropped there is an obligation appearing or
 * disappearing with no diagnostic to notice it.
 *
 * Case is the trap, and the shortcut's one rule is what disarms it: declining is
 * always safe, accepting is not. `filepath.Rel` compares path elements the way
 * the platform does; case-insensitively on Windows, case-sensitively
 * everywhere else; so a shortcut that folds case accepts a differently-cased
 * sibling that POSIX rejects. Comparing exactly can only ever decline early,
 * which the general form behind it then answers correctly on both.
 *
 * The case rows therefore expect another answer on Windows than elsewhere: there
 * the general form accepts the path that the shortcut declined, and elsewhere
 * both refuse it.
 *
 *  1. Take roots and paths that sit below, beside, above, and beyond each other.
 *  2. Answer each through `relativeProjectPath`.
 *  3. Assert the relative path written beside the row, or the refusal.
 *
 * @evidence contracts/testing.md#behavioral-verification relativeProjectPath must return the path and the membership flag written beside every named subcase. A shortcut that admits case-different siblings, or path prefixes without a separator, gives another answer.
 * @evidence contracts/testing.md#independent-expectations Each expected path is written out by hand from the meaning of containment, and the two case rows from the letter case that `filepath.Rel` gives the running system. No second calculation supplies them.
 * @evidence contracts/testing.md#distinguishing-cases The named rows cover nested and direct children, unclean and ascending segments, siblings, case-different roots and files, a sibling sharing only a string prefix, the root itself, empty root and empty path. t.Run retains each row's failure name.
 * @evidence contracts/testing.md#execution-ownership TestPathShortcutAgreesWithTheGeneralForm is a Go unit entry beside the owning evidence package. The repository Go runner executes it in the native test process; fixtures and direct rule calls exercise portable operations without installing a consumer or building a producer.
 */
func TestPathShortcutAgreesWithTheGeneralForm(t *testing.T) {
  // An empty want is a path outside the root.
  folded := ""
  if runtime.GOOS == "windows" {
    folded = "x.ts"
  }
  for _, test := range []struct {
    name     string
    root     string
    absolute string
    want     string
  }{
    {name: "below", root: "/repo", absolute: "/repo/src/x.ts", want: "src/x.ts"},
    {name: "directly below", root: "/repo", absolute: "/repo/x.ts", want: "x.ts"},
    {name: "unclean segment", root: "/repo", absolute: "/repo/./src/x.ts", want: "src/x.ts"},
    {name: "ascending", root: "/repo", absolute: "/repo/../other/x.ts"},
    {name: "beside", root: "/repo", absolute: "/other/x.ts"},
    {name: "case-different root", root: "/repo/API", absolute: "/repo/api/x.ts", want: folded},
    {name: "case-different file", root: "/repo", absolute: "/REPO/x.ts", want: folded},
    {name: "prefix without separator", root: "/repo", absolute: "/repository/x.ts"},
    {name: "equal", root: "/repo", absolute: "/repo", want: "."},
    {name: "empty root", root: "", absolute: "/repo/x.ts"},
    {name: "empty path", root: "/repo", absolute: ""},
  } {
    t.Run(test.name, func(t *testing.T) {
      relative, inside := relativeProjectPath(test.root, test.absolute)
      if relative != test.want || inside != (test.want != "") {
        t.Fatalf(
          "relativeProjectPath(%q, %q) = (%q, %v), want (%q, %v)",
          test.root,
          test.absolute,
          relative,
          inside,
          test.want,
          test.want != "",
        )
      }
    })
  }
}
