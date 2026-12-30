package linthost

import (
  "slices"
  "testing"
)

// TestUnicornCatchErrorNameAgreesWithUpstream verifies which parameters
// `unicorn/catch-error-name` reads, which names it allows, and that it advises a
// name which no other value of the code has.
//
// The rule once read `catch` clauses only, so `promise.catch((err) => …)` passed.
//
//  1. Report the parameter of each clause and handler, and pass the calls and
//     parameters beside them.
//  2. Pass the names that end in the expected one.
//  3. Read the advised name beside a declared, a global and a nested name.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript, and its reported texts and messages are compared.
// @evidence contracts/testing.md#independent-expectations The test file of eslint-plugin-unicorn 64.0.0 decides the rows, and the scopes of ECMAScript decide the free names.
// @evidence contracts/testing.md#distinguishing-cases Each passed call differs from a reported one in its method, its argument count or its parameter, and each taken name comes from another scope.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornCatchErrorNameAgreesWithUpstream(t *testing.T) {
  const rule = "unicorn/catch-error-name"
  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {rule, "p.catch(a => a); p?.catch(b => b); p.catch((function (c) {})); (p.catch)(async (d) => {}); p.then(undefined, e => e); p.then(f => f, (g: Error) => g);", []string{"a", "b", "c", "d", "e", "g"}},
    {rule, "p.catch?.(a => a); p.catch(a => a, b); p.then(a => a); p.then(b, a => a, c); p.then(...b, a => a); p['catch'](a => a); f(a => a); p.finally(a => a); p.catch(handler);", nil},
    {rule, "p.catch(() => {}); p.catch(({ message }) => {}); p.catch((a = 1) => {}); p.catch((...a) => {}); p.catch(function (this: b, a) {}); p.catch(_ => {}); try {} catch {} try {} catch ({ message }) {}", nil},
    {rule, "p.catch(_ => _); try {} catch (_) { _ = 1; }", []string{"_", "_"}},
    {rule, "try {} catch (error__) {} try {} catch (parseError_) {} try {} catch (parse_error) {} p.catch(typeerror => {});", nil},
  })

  for _, row := range []struct {
    source string
    want   []string
  }{
    {"try {} catch (err) { f(err, { err }); err = c; }", []string{"`err` should be named `error`"}},
    // A name that is taken around, within, or by a global stays its own.
    {"const f = (error) => { const error_ = 1; p.catch(foo => {}); };", []string{"`foo` should be named `error__`"}},
    {"p.then(undefined, function error(err) { return err; });", []string{"`err` should be named `error_`"}},
    {"try {} catch (err) { const error = 1; }", []string{"`err` should be named `error_`"}},
    {"p.catch((err) => { const error = 1; });", []string{"`err` should be named `error_`"}},
    {"p.catch(function (err) { { var error = 1; } });", []string{"`err` should be named `error_`"}},
    {"p.catch((err) => { { const error = 1; } });", []string{"`err` should be named `error`"}},
    {"p.catch((err) => (error) => err);", []string{"`err` should be named `error_`"}},
    {"p.catch((err) => (error) => 1);", []string{"`err` should be named `error`"}},
    {"p.catch((err) => error);", []string{"`err` should be named `error_`"}},
    {"p.catch((err) => a.error);", []string{"`err` should be named `error`"}},
    // Two clauses take their new names together.
    {"try {} catch (a) { try {} catch (b) { f(a, b); } }", []string{"`a` should be named `error`", "`b` should be named `error_`"}},
    {"try {} catch (a) { try {} catch (b) { f(b); } f(a); }", []string{"`a` should be named `error`", "`b` should be named `error`"}},
  } {
    _, _, findings := runRuleFindingsSnapshot(t, rule, row.source, nil)
    var got, want []string
    for _, finding := range findings {
      got = append(got, finding.Message)
    }
    for _, advice := range row.want {
      want = append(want, "The catch parameter "+advice+".")
    }
    if !slices.Equal(got, want) {
      t.Errorf("%s advises %q, want %q", row.source, got, want)
    }
  }
}
