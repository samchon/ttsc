package linthost

import (
  "encoding/json"
  "testing"
)

// TestUnicornCatchErrorNameAgreesWithUpstream verifies which parameters
// `unicorn/catch-error-name` reads, which names it allows, and that its fix
// renames a parameter without changing what any name of the code means.
//
// The rule once read `catch` clauses only, knew no option and offered no fix, so
// `promise.catch((err) => …)` passed.
//
//  1. Report the parameter of each clause and handler, and pass the calls and
//     parameters beside them.
//  2. Run the allowed names under each option.
//  3. Rename beside a declared, a global and a nested name, and in shorthand
//     properties and types.
//  4. Withhold the fix where no name fits, and refuse options of another shape.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript with each option, and its findings and fixed texts are compared.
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
  })

  for _, row := range []struct {
    source, options string
    want            int
  }{
    {"try {} catch (exception__) {} try {} catch (descriptiveException) {} try {} catch (a_exception_) {}", `{"name":"exception"}`, 0},
    {"try {} catch (error) {}", `{"name":"exception"}`, 1},
    {"try {} catch (skipThis) {} p.catch(skipThis__ => {});", `{"ignore":["^skipThis$"]}`, 0},
    {"try {} catch (mayskip) {}", `{"ignore":["^skip"]}`, 1},
    {"try {} catch (_) { f(_); }", `{"ignore":["^_$"]}`, 0},
    {"try {} catch (err) {}", `{"ignore":[]}`, 1},
  } {
    _, _, findings := runRuleFindingsSnapshot(t, rule, row.source, json.RawMessage(row.options))
    if len(findings) != row.want {
      t.Errorf("%s with %s has %d findings, want %d", row.source, row.options, len(findings), row.want)
    }
  }

  for _, row := range [][2]string{
    {"try {} catch (err) { f(err, { err }, { err: 1 }, a.err); ({ err } = b); err = c; }", "try {} catch (error) { f(error, { err: error }, { err: 1 }, a.err); ({ err: error } = b); error = c; }"},
    {"p.catch((err: a): err is b => { let c: typeof err.d; { const err = 1; err; } return e(err); });", "p.catch((error: a): error is b => { let c: typeof error.d; { const err = 1; err; } return e(error); });"},
    {"try {} catch (err) { let a: typeof b.err, c: typeof b.err.d; }", "try {} catch (error) { let a: typeof b.err, c: typeof b.err.d; }"},
    // A name that is taken around, within, or by a global stays its own.
    {"const f = (error) => { const error_ = 1; p.catch(foo => {}); };", "const f = (error) => { const error_ = 1; p.catch(error__ => {}); };"},
    {"p.then(undefined, function error(err) { return err; });", "p.then(undefined, function error(error_) { return error_; });"},
    {"try {} catch (err) { const error = 1; }", "try {} catch (error_) { const error = 1; }"},
    {"p.catch((err) => { const error = 1; });", "p.catch((error_) => { const error = 1; });"},
    {"p.catch(function (err) { { var error = 1; } });", "p.catch(function (error_) { { var error = 1; } });"},
    {"p.catch((err) => { { const error = 1; } });", "p.catch((error) => { { const error = 1; } });"},
    {"p.catch((err) => (error) => err);", "p.catch((error_) => (error) => error_);"},
    {"p.catch((err) => (error) => 1);", "p.catch((error) => (error) => 1);"},
    {"p.catch((err) => error);", "p.catch((error_) => error);"},
    {"p.catch((err) => a.error);", "p.catch((error) => a.error);"},
    // Two clauses take their new names in one run.
    {"try {} catch (a) { try {} catch (b) { f(a, b); } }", "try {} catch (error) { try {} catch (error_) { f(error, error_); } }"},
    {"try {} catch (a) { try {} catch (b) { f(b); } f(a); }", "try {} catch (error) { try {} catch (error) { f(error); } f(error); }"},
  } {
    assertFixSnapshot(t, rule, row[0], row[1])
  }
  assertFixSnapshotWithOptions(t, rule, "try {} catch (error) { f(error); }", `{"name":"default"}`, "try {} catch (default_) { f(default_); }")

  assertNoFixSnapshot(t, rule, "try {} catch (err) { var err = 1; }")
  _, _, findings := runRuleFindingsSnapshot(t, rule, "try {} catch (e) {}", json.RawMessage(`{"name":"1 a"}`))
  if len(findings) != 1 || len(findings[0].Fix) != 0 || findings[0].Message != "The catch parameter `e` should be named `1 a`." {
    t.Errorf("a name that is no identifier gives %+v, want one finding without a fix", findings)
  }

  for _, options := range []string{`"error"`, `{"name":null}`, `{"name":1}`, `{"ignore":"a"}`, `{"ignore":["("]}`, `{"ignore":[null]}`, `{"other":1}`} {
    if _, err := newRuleSnapshotEngine(rule, json.RawMessage(options)); err == nil {
      t.Errorf("the options %s must be refused", options)
    }
  }
}
