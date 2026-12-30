# Workflow

Complete each step across the whole mission before starting the next.

1. [Research](#research) the scope.
2. Develop each part together with all its consumers.
3. Verify the whole scope each [round](#rounds).

## Research

Before development, establish all of the following from sources, measurements or experiments.

- All requirements, plus every defect found by inspecting the whole scope, reported or not
- Each defect's cause, confirmed by a [check that could disprove it](repair.md#before-editing)
- Every other place with the same cause, including copies of the defective rule in other packages and in the other language
- Established methods read at their sources, never recalled from memory, and why the chosen method fits unless [prescribed](#prescribed-methods)
- All consumers, conflicts and prior attempts

Never develop on a guess.

## Rounds

A round is one complete pass, such as a CI run with its logs, a review or an inspection. Collect all findings before fixing any.

Once all causes are confirmed, fix them and their effects across the scope in one batch. Never fix symptoms individually. Fixing A alone breaks B, and fixing B alone breaks A again. Check the batch in the next round.

If the next round reveals a failure the batch caused or a cause it claimed to fix, investigate that cause again.

## Prescribed methods

First implement the prescribed method and verify the whole affected scope in one round under the original conditions. Only if that round disproves it, change just the disproved premise, record the contrary result and repeat verification under the same conditions.

## No waiting

Continue until completion unless a pending user decision or missing authorization blocks every remaining task. While results or decisions are pending, pursue all independent work.
