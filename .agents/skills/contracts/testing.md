# Test Contracts

Answer for every unit and E2E test from its actual assertions and execution path, including cases registered through a shared harness. A passing run is not an answer.

## Behavioral verification

Does the test exercise the operation that owns the behavior?

Call the operation on the smallest fixture that makes the behavior observable. Test a composition's decisions with prepared inputs and exercise its parts directly.

A check of repository arrangement is not a test; delete it. Examples are a file existing, a manifest or document containing a string, a workflow having a step, source matching a pattern and two files agreeing.

## Independent expectations

Would the expected results distinguish correct behavior from a plausible defect?

Derive expectations from the contract, a specification or a cited reference, never from the implementation under test or a snapshot of its output. State that basis and any oracle limitation.

## Distinguishing cases

Do the cases expose every decision the test owns?

Choose cases that expose distinct decisions, including adjacent boundaries and empty, limit, malformed and failure inputs where they matter. Keep the assertion that catches each defect when reducing execution cost. State this test's contribution and the cases another test owns.

## Execution ownership

Does the test run at the layer that owns its behavior?

A unit test reaches portable semantics without installing a consumer, building a native artifact or starting a real host. An E2E test exercises a necessary real connection. Keep them in separate populations, runners and Evidence selections. Moving or relabeling a file does not change its layer.

State the layer, the discoverable entry and who owns dynamically registered cases.
