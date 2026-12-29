# C# caller benchmark

The [fixture](compatibility.mjs) has four C# files, a partial class and
13 hand-labelled pairs of caller and callee methods. It exercises calls
across files, generic return types, LINQ, dictionary lookups, inferred
locals and conditional access. Two calls from the same method to the
same target count as one pair.

## Result on GitNexus 1.6.12

| Index | Expected pairs found | Unexpected pairs | Time to index |
| --- | ---: | ---: | ---: |
| Native | 7/13 | 0 | 6.302 s |
| Native plus Roslyn | 13/13 | 0 | 8.160 s |

Both configurations found all six original pairs in the partial-class
example. Of the seven calls made by `Pipeline.Process`, native analysis
found `Notify`. Roslyn supplied `Get`, `Confirm`, `Record`, `Wake`,
`Reschedule` and `Check`. The persisted graph contained six edges with
the reason `roslyn-invocation`.

These are single runs on a shared Windows machine with Node 24.22.1
and .NET SDK 10.0.404. The adapter run took 1.858 seconds longer. Timing
includes starting the analyzer and excludes publishing the helper, waiting
for a machine slot and querying the graph. The native run went first, so
cache warmth and machine load may affect the comparison. This small fixture
targets known binding challenges. It cannot estimate repository-wide recall
or predict overhead for larger projects.

## Reproduce

Install Node.js 22.18+ or 24.11+ and the .NET 10 SDK. From the project root
run the same commands used by the [compatibility workflow](.github/workflows/compatibility.yml).

```sh
npm install --prefix artifacts/upstream --no-audit --no-fund --no-save gitnexus@1.6.12
node test.mjs artifacts/upstream/node_modules/gitnexus/dist/cli/index.js
```

The runner builds the helper, runs the unit tests and creates a temporary
Git repository. It forces a fresh index twice with full-text search skipped
and separate GitNexus home directories. Only the second process loads the
adapter. A Cypher query reads caller names, callee names and edge reasons
from each saved index. The runner checks the expected pairs, flags any new
unexpected pair and verifies that the number of persisted Roslyn edges
matches the adapter's log. It removes the temporary files on exit.
