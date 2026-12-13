# The entry node that was never in the graph

**Written 2026-12-13 (iteration 452).** This document closes an axis nobody had opened: not a ranking signal, not a
threshold, but the **name** of a node. TrainTicket's entry is spelled `ts-ui-dashboard` in the corpus and `ts-ui` in
our topology, and the edge matcher required both endpoints to appear verbatim. The consequence is 7 594 topology
edges the engine has never seen.

---

## 1. The finding, in one paragraph

`buildFromRegistry` keeps a topology edge only when **both endpoints are ids the case's own telemetry names**. That
is the correct rule, and it is what keeps a graph from referring to services a case does not have. It assumes the
corpus spells a node the way the topology does — true for OnlineBoutique (`frontend`) and SockShop (`front-end`),
false for TrainTicket, where **245 of 245 cases** carry `ts-ui-dashboard` and **none** carries `ts-ui`. So the 36
out-edges the topology declares for the entry were dropped in every TrainTicket case, the entry was then
ring-connected as if it were an unknown service, and the corpus's own root — `ts-ui-dashboard` in 1 421 of 1 422
cases — reached the engine with a made-up edge instead of its real ones.

The census over the recorded 735-case term dump:

| system         |   cases | ids the rule moved |    topology edges before → after |
| -------------- | ------: | ------------------ | -------------------------------: |
| TrainTicket    |     245 | `ts-ui-dashboard`  | 12 494 → **20 088** (**+7 594**) |
| OnlineBoutique |     245 | —                  |                        906 → 906 |
| SockShop       |     245 | —                  |                    1 656 → 1 656 |
| **corpus**     | **735** | 1 id               |     **15 056 → 22 650 (+7 594)** |

Per case, TrainTicket goes from **51 to 82** visible edges (+60 %). The other two systems are untouched, which is
the control: a rule that also moved them would be a rule with a bug.

Reproduce with one command and any dump of the same shape:

```
pnpm exec tsx benchmarks/src/run-topology-alias-census.ts <terms-dump.ndjson>…
```

## 2. Why a test could not see it

`benchmarks/__tests__/rcaeval-topology.test.ts` names its TrainTicket fixture `re1tt_ts-ui_cpu_1` with services
`['ts-ui', 'ts-travel-service']` — the **topology's** spelling used as the **case's** spelling. The builder was
therefore tested against the one corpus that cannot disagree with it. This is the same shape as iteration 451's
`default-claims` finding, one layer down: an instrument that reads its own convention back cannot detect a
convention mismatch.

The second source that makes this a fact rather than an inference is inside the repository already:
`packages/kinetic/src/benchmarks/loaders/fse26-loader.ts` writes the TrainTicket entry as `'ts-ui-dashboard'` and
gives it the business services as callees — the identity the FSE'26 path has always assumed and the RCAEval path
never applied.

## 3. The rule, and its four refusals

An alias exists when a dataset id is **absent** from the topology, ends in one declared suffix (`-dashboard`), and
the id left after stripping that one suffix **is** a topology id.

| case                                          | result     | why                                       |
| --------------------------------------------- | ---------- | ----------------------------------------- |
| `ts-ui-dashboard`, topology has `ts-ui`       | alias      | the decorated spelling of a declared node |
| `ts-ui`, topology has `ts-ui`                 | no alias   | already named directly                    |
| `ts-avatar-service`, no such topology id      | unresolved | stripping must not invent a target        |
| `ts-ui` **and** `ts-ui-dashboard` in one case | no alias   | merging them would delete a measured node |
| `ts-ui-dashboard-dashboard`                   | unresolved | one suffix, not a chain                   |

No fuzzy matching, no case folding, no word-order normalisation. A rule loose enough to map
`ts-notification-service` onto `ts-verification-code-service` would connect nodes the corpus does not connect — and
the recorded TT ids show why that temptation exists: 25 of the 33 distinct unmatched ids are `-mongo`/`-mysql`
datastore nodes and 8 are dataset-only components (`istio-init`, `ts-avatar-service`, `ts-news-service`,
`ts-ticketinfo-service`). Those stay ring-connected. They are the next axis, not this one.

## 4. What the switch is for, and why it ships off

The rule restores edges; it does not claim a cell. Connecting the entry changes what every containment and
propagation term sees on 245 of 735 cases, and a graph edit measured only in edges is a graph edit whose effect on
accuracy is **unknown**. So:

- `BENCHMARK_TOPOLOGY_ALIASES` empty → **off**, which reproduces every cell published before this iteration byte for
  byte (`benchmarks/__tests__/topology-aliases.test.ts` pins the off arm as "every entry edge is `ring-connect`").
- `BENCHMARK_TOPOLOGY_ALIASES=1` → **on**. The arm is stated as a **knob**, `anomaly_knobs=graphaliases=1`, on every
  job of `benchmark-rcaeval.yml` that parses the packed block (seven of them, the ones that walk the corpus), and it
  is written with `export` — not to `$GITHUB_ENV`.

That last word is a defect this document has to record, because the first version got it wrong and the wrong
version ran. `$GITHUB_ENV` sets variables for **subsequent** steps, and the knob block is parsed by the very step
that then invokes the runner: so the arm was accepted, the run started, and the graph builder read the variable as
unset. The dispatch would have measured its own control and reported the rule as worth nothing — a published
falsification of a rule that was never switched on. `export` reaches the process this step spawns, which is the only
scope that matters, and `topology-alias-knob.test.ts` now asserts the pair: the arm and the invocation must be in
the same script.

It was a repository variable for exactly one iteration, and the reason it stopped being one is worth recording
because the mistake is attractive: a variable is _easier_ to set than a knob, and the degraded-mode switch
(`BENCHMARK_EMBEDDING_FALLBACK`) is a variable for a good reason — an exhausted balance is a property of the
**account**, true of every run until someone tops it up. An A/B is the opposite kind of fact: it is true of ONE
run. A variable that says `1` therefore turns the rule on for whatever queued run drains next, so the treated arm
destroys its own control, and the 452 closeout recorded precisely that — the A/B could not be dispatched while
anything was queued. A knob cannot have that failure mode: it is read by the run that states it and by nothing
else, and `topology-alias-knob.test.ts` fails if the global read ever comes back.

**Pre-registration.** If the entry's real edges are worth what the theory says they are worth — a fault in a
business service propagates _up_ to the entry, and the entry is a container rather than a source — then the
TrainTicket cells should move **up**, and `RE3:TrainTicket` (the weakest cell, 63.3 %) is where it should show
first. The falsifier: a TrainTicket cell that moves **down**, or no movement at all, refutes the rule's value; in
either case the default stays off and the rule is reported as a measured non-improvement. No cell is claimed here,
and the default is not flipped on a projection.

## 5. What was changed

| file                                               | change                                                                                                                                                                                                               |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `benchmarks/src/topology-aliases.ts`               | **new** — the rule, its four refusals, and the topology-id → case-node index                                                                                                                                         |
| `benchmarks/src/topology-alias-census.ts`          | **new** — per-system case count, moved ids, edges before/after, and the renderer                                                                                                                                     |
| `benchmarks/src/run-topology-alias-census.ts`      | **new** — the instrument, runnable on any term dump                                                                                                                                                                  |
| `benchmarks/src/rcaeval-topology.ts`               | the edge matcher reads the index instead of raw membership; `RCAEvalGraphOptions`, `topologyAliasesEnabled`, `topologyShapeOf`; the semantic phase no longer re-asks the embedder about an id the rule already bound |
| `benchmarks/__tests__/topology-aliases.test.ts`    | **new** — 23 tests: the rule's five cases, the index, the graph with the switch on and off, the census, the ordering convention, and the entry's real edge                                                           |
| `benchmarks/vitest.config.ts`                      | both modules registered in the coverage population                                                                                                                                                                   |
| `.github/workflows/benchmark-rcaeval.yml`          | the switch as a knob (`graphaliases`), accepted by every job that parses `anomaly_knobs`, written to `$GITHUB_ENV` because the graph is built before the ranking                                                     |
| `benchmarks/__tests__/topology-alias-knob.test.ts` | **new** — 6 tests: one arm per knob loop, both poles, the failing default, `$GITHUB_ENV` rather than `RANKING_ARG`, no leftover global read, and the key named in the description a dispatcher reads                 |
| `benchmarks/src/topology-aliases.ts` docblock      | the +7 594 measurement recorded where the rule lives                                                                                                                                                                 |

No ranking weight moved, no threshold moved, and with the switch off no behaviour changed at all.

## 6. What this is not

- **Not a cell claim.** No accuracy number appears in this document, because no corpus was walked.
- **Not a general alias table.** One suffix, one system, one id — the smallest rule that explains the measurement.
- **Not the datastore axis.** The 25 `-mongo`/`-mysql` ids are dependencies, not aliases; connecting them is a
  different edit with a different direction (`service → datastore`), and it is named here so that the next iteration
  does not rediscover it as a surprise.
