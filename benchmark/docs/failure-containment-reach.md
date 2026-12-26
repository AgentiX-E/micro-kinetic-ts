# The failure channel cannot name a role

**Arms:** `failedEdgeFirst=true` with `failedEdgeFirstScope=unexplained` (iteration 313), then
`failureContainmentScope ∈ {global, global-measured}` (iteration 314). **Control:** the same commit, no flag.
**Corpus:** 1 422 RCABench cases, one run each, no model call, `$0`. **Read:** the second arm on the
failed-edge axis is refused at **1 049 against 1 156 `Top@1`** — and the arm that follows from *why* it failed
reads **1 186 with 30 gained and none lost** — and it is the scope the FSE'26 dispatch now states (§6).

This document is the read. `docs-repository:preregistration-312.md` and `docs-repository:preregistration-313.md`
are the priors.

---

## 1. What the residual membership measured

Iteration 312 partitioned the ranking on membership in the failed-edge ledger (credited first) and measured
**−170**. Iteration 313 partitioned it on a narrower membership — the candidates whose failures their own calls
do not explain, `unexplainedFailures(v) = max(0, inbound(v) − outgoing(v))` — and the hypothesis was that the
narrower set excludes the relay.

| | control | `credited` (312) | `unexplained` (313) |
| --- | ---: | ---: | ---: |
| `Top@1` | **1 156** | 986 | **1 049** |
| `Top@3` | 1 228 | 1 232 | **1 323** |
| `Top@5` | 1 249 | 1 293 | **1 348** |
| gained / lost | — | 71 / 241 | **135 / 242** |

The narrower membership bought 64 more gains and **one more loss**. That is the shape of a statistic that is
more specific on the population it *reaches* and exactly as unspecific on the population that *defeats* it.

| fault type | control | `unexplained` | Δ |
| --- | ---: | ---: | ---: |
| `HTTPResponseReplaceCode` | 171 | **229** | **+58** |
| `HTTPRequestReplaceMethod` | 139 | **174** | +35 |
| `JVMException` | 32 | **41** | +9 |
| `NetworkBandwidth` | 23 | **31** | +8 |
| `NetworkPartition` | 72 | 78 | +6 |
| `HTTPResponseDelay` | 68 | 73 | +5 |
| `JVMMemoryStress` | **171** | **26** | **−145** |
| `ContainerKill` | **89** | **23** | **−66** |
| `PodFailure` | **24** | **4** | **−20** |
| `PodKill` | **10** | **6** | **−4** |

The four loss families are the same four iteration 312 lost, at the same counts, ±1. So the second arm's
membership change did nothing to the failure and everything to the reach. **The hypothesis that the residual
separates a source from a relay is refuted** — and the reason is one measurement away.

## 2. What the ledger actually contains, per service

`scripts/dump-failure-flows.ts` prints, per case, the four counts the pass reads and the residual both ways.
Sampled 20 cases per family (150 total, `$0`):

| fault type | n | ground truth has **no** flow row | truth is a lead | control's rank-1 is a lead |
| --- | ---: | ---: | ---: | ---: |
| `JVMMemoryStress` | 20 | **20 (100 %)** | 0 | 0 |
| `ContainerKill` | 20 | **20 (100 %)** | 0 | 0 |
| `PodFailure` | 20 | **20 (100 %)** | 0 | 0 |
| `PodKill` | 10 | **10 (100 %)** | 0 | 0 |
| `HTTPResponseReplaceCode` | 20 | 0 | **20** | **20** |
| `HTTPRequestReplaceMethod` | 20 | 0 | **20** | 18 |
| `JVMException` | 20 | 1 | 19 | 18 |
| `NetworkBandwidth` | 20 | 2 | 18 | 12 |

Two rows carry the whole result.

### 2.1 In the four loss families the truth is not in the ledger at all

```
ts0-ts-auth-service-stress-nlpsfx          truth ts-auth-service   in=0  out=0   residual 0
                                            rank 1 ts-auth-service  in=0  out=0
                                            rank 4 ts-ui-dashboard  in=57 out=0   residual 57  share 1.00
```

A `JVMMemoryStress` (or kill, or pod-failure) fault **fails no call at its own service**: the requests that
arrive there are slow, and the ones that fail are the load source's, at the front door. So the ground truth has
no `knownIn`, no `knownOut`, no `novelIn`, no `novelOut` — it is *absent from the population the rule ranks*, and
no membership rule over that population can ever promote it.

The control already answers these cases correctly (`rank 1` above). The arm demotes the truth only because
promotion is a **displacement**: the relay is put first, and the truth moves down by one. Iteration 312 said this
in ranks ("93 fall from 1 to 2"); this is the same fact in the channel's own units.

### 2.2 In the two gain families the truth *is* a lead — and so is the relay

```
ts0-ts-basic-service-response-replace-code-4vn4gg   truth ts-basic-service  in=439 out=0  residual 439
                                                     rank 1 ts-basic-service
                                                     rank 2 ts-travel2-service in=97 out=439 residual 0
```

Here the partition is right, because the relay's failures are fully explained by its own calls. That is the
asymmetry the pass was built to read, and it is real: 58 of the 58 convert.

## 3. Why no threshold, weight or reading rescues it

The two signatures are **identical** on the channel:

| | entry-point fault | stress downstream |
| --- | --- | --- |
| rank-1 node's `knownIn` | 439 (fails) | 57 (fails) |
| rank-1 node's `knownOut` | 0 | **0** |
| rank-1 node's residual share | 1.00 | **1.00** |
| ground truth present in the ledger | yes (it *is* the rank-1 node) | **no** |

A monotone credit cannot separate them (same sign, same share). A threshold cannot (same 1.00). A choice of
reading (`shape` vs `counts`) cannot (no novel rises in either). And the difference that *does* separate them —
whether the truth is in the ledger — is not a function of the case: it is a function of **which fault family the
case belongs to**, which is the label.

That is the closure, stated as a property rather than as a measurement:

> On this corpus the failure channel is a statement about **which interface failed**, not about **which service
> caused it**. In the four families where the fault does not fail a call at its own site, the causal service is
> absent from the channel entirely; in the families where it does, the causal service is present. The channel
> therefore carries the label, not a feature of the case — and any rule that promotes ledger members over
> non-members is trading one family's gain for another family's loss at a rate the corpus fixes in advance.

## 4. What is left to try: REACH, not membership

The one thing the read does *not* close is the shipped pass's own restriction. `applyFailureContainment` is
stated over **neighbouring positions**: a caller is inverted with its callee only when the fusion placed them
next to each other. The correct inversions the 313 arm found are mostly pairs the fusion placed apart (the truth
at 37 or 43, its caller at 1). Adjacency is a property of the *fusion's order*; the failing edge is a property of
the *case*, and the rule needs only the second.

So iteration 314 keeps the rule and widens the population of pairs it may compare — **a caller/callee pair on a
failing edge, at any distance** — which cannot demote a candidate no edge relates, and therefore cannot repeat
the 242 losses by construction. Two states, because there is a second restriction that is not obviously safe:

| state | pairs it may compare | why it exists |
| --- | --- | --- |
| `adjacent` | neighbours only | the traversal every number published before this iteration was measured on |
| `global` | any pair on a failing edge | adjacency is the fusion's property, not the case's |
| `global-measured` | as `global`, both sides measured | `unexplainedFailures(undefined) = 0` reads an **unmeasured** candidate as a fully explained one, so the unguarded rule can demote a node it has no evidence about |

The guard is not invented here: the latency pass in the same class already refuses pairs on exactly this ground
("an unmeasured candidate read as a measured zero would invert on evidence nobody collected"), and §2.1 is that
defect made visible — the truth in a stress case *is* the unmeasured candidate.

**Bar**, fixed before the run: `Top@1 > 1 156`, no fault type below its control cell, and `JVMMemoryStress`,
`ContainerKill`, `PodFailure` and `PodKill` at their control counts (the four the axis has cost twice).

## 5. What the reach measured

| arm | `Top@1` | `Top@3` | `Top@5` | gained | lost |
| --- | ---: | ---: | ---: | ---: | ---: |
| control (`adjacent`) | 1 156 | 1 228 | 1 249 | — | — |
| `global` | **1 186** | **1 236** | **1 255** | 30 | **0** |
| `global-measured` | **1 186** | **1 236** | **1 255** | 30 | **0** |

**Thirty gained, none lost, and no fault type below its control cell** — the bar is met by the strictest of its
four conditions, because a rule that only compares pairs a failing edge relates cannot demote a candidate no edge
relates.

| fault type | Δ `Top@1` |
| --- | ---: |
| `NetworkBandwidth` | **+7** |
| `HTTPRequestReplaceMethod` | **+7** |
| `NetworkPartition` | **+5** |
| `JVMException` | +3 |
| `HTTPResponseReplaceCode` | +2 |
| `HTTPResponseReplaceBody` | +2 |
| `NetworkLoss` | +2 |
| `HTTPResponseDelay` | +2 |
| the other thirteen types | **0** |

The movement is the shape the mechanism predicts. **Thirty cases reached rank 1**: 21 from rank 3, one from rank 2,
four from rank 4, and four from ranks 7, 29, 31 and 41. Twenty-eight more changed rank without reaching first
place: six rose into the top ten from as deep as rank 41, and **two fell**, 2 → 4 and 3 → 4, so `Top@3` gains 10 and
loses 2 on the way to its net +8 while `Top@5` gains 6. **The rule is not monotone at every position**, and the
two demotions are the honest part of this table: an inversion that is right about a pair can still be wrong about
the case, and the bar was set on `Top@1` — where no case lost ground — rather than on a profile nobody stated.

**The two wide states are byte-identical over 1 422 cases**, so the evidence guard costs nothing here. It is still
the state that the flag names when it is passed: §2.1 is the defect it refuses, and a future corpus that *does*
record a failed call at a stress-injected service would meet it on the first case.

## 6. What ships, and the half it now has been measured on

> This section is the iteration-313 record, kept because the reading is what moved the default later. Read the
> table's "engine default" row as historical: **iteration 503 moved `DEFAULT_FAILURE_CONTAINMENT_SCOPE` to
> `'global-measured'`** once both halves had been measured on it (§8), and the FSE'26 published cell has since
> moved to **1 266 (89.03 %)** through the mirror licence (§7) and the `either` gate (`docs/failed-edge-gate.md`
> §15).

**Two numbers, one flag, one owner (at iteration 313).**

| where | configuration | `Top@1` | how it is stated |
| --- | --- | ---: | --- |
| FSE'26 dispatch (the published RCABench cell at iteration 313) | `global-measured` | **1 186 (83.40 %)** | stated on the command line in `.github/workflows/fse26-benchmark.yml`, printed on every artifact |
| engine default before iteration 503 | `adjacent` | **1 156 (81.29 %)** | `DEFAULT_FAILURE_CONTAINMENT_SCOPE`, one constant, one owner — now `'global-measured'` (§8) |
| RCAEval dispatch at iteration 313 | `adjacent` (it does not pass the flag) | 666/735 (90.61 %) | measured identical under both, below — the default now states `global-measured`, and the cells were read back unchanged on it (§8) |

The FSE'26 dispatch **states** the arm rather than defaulting it, and that is the whole release surface: no
runner-side constant exists (`packages/kinetic/__tests__/unit/ranking-default-owners.test.ts` forbids one, and the
first draft of the CLI was refused by it), and `ranking_knobs` is at its input budget, so a dispatch cannot select
a scope — it runs the one scope it names. Because the flag is passed, `formatFSE26ConfigLine` prints
`failureContainmentScope=global-measured` and the arm cannot travel unlabelled.

**The golden half has now been measured, and it is identical.** The measurement cost nothing and was not planned:
the Benchmark run dispatched on `accc80d` built a tree whose engine default *was* `global-measured`, so its six
RCAEval artifacts are the wide reach's reading on the golden half, and the run dispatched on `f48b3de` — a tree with
no scope option at all — is the control.

| protocol | control (`f48b3de`, run `44510333154`) | wide (`accc80d`, run `44526586296`) | differing lines |
| --- | ---: | ---: | ---: |
| RE1, inject-time | 92.0 % | 92.0 % | 1 (`Total duration`) |
| RE2, inject-time | 92.2 % | 92.2 % | 1 (`Total duration`) |
| RE3, inject-time | 80.0 % | 80.0 % | 1 (`Total duration`) |
| RE1, no inject-time | 86.1 % | 86.1 % | 1 (`Total duration`) |
| RE2, no inject-time | 87.8 % | 87.8 % | 1 (`Total duration`) |
| RE3, no inject-time | 63.3 % | 63.3 % | 1 (`Total duration`) |
| RE3, novelty signal | 63.3 % | 63.3 % | 1 (`Total duration`) |

**735 cases × six protocols, and the only byte that differs in any of the six artifacts is the wall clock.** So the
sentence this section carried one revision ago — *"the RCAEval cells are not measured under the wide reach"* — is
retired by a measurement rather than by an argument: the pass is built and live on that half (the correction recorded
below stands), and on this corpus it produces the same ranking as the neighbour-only rule, case for case.

**The shipped cell was re-verified after the refactor, not assumed.** The same commit that added the three scopes
split `applyFailureContainment` into `invertAdjacent` and `liftCallers`. A no-flag run of the 1 422-case archive
reproduces the iteration-313 control **case for case** — 1 422 of 1 422 per-case rows identical, `Top@1` 1 156, and
the flagged run reproduces the arm **case for case** as well (1 186, `Top@3` 1 236, `Top@5` 1 255, 0 of 1 422 rows
differing from the pre-refactor arm). The split is therefore a refactor in the strict sense.

**And the golden half was re-read a third time on the commit that ships this**, for the same reason: the Benchmark
run on that commit (`3742e97`, run `44553978275`) reads RE1 92.0 %, RE2 92.2 %, RE3 80.0 % — 666/735, the published
90.61 % — with **zero non-timing differences** against the `f48b3de` control. Three trees, three release surfaces,
one set of golden cells.

Two drafts of this section were wrong before it, and both are kept because both errors are one command away:

> **Error 1 — "the golden half is inert by construction".** The claim was that the RCAEval cells carry no per-call
> failure column. `run-rcaeval.ts` attaches `failedTraceEdges` from a **streaming pass over `traces.csv`**, so the
> failure flow IS built on that half and the pass IS live there. The claim was false, it was checkable in one
> `grep`, and acting on it would have shipped an unmeasured change to half of the published record.
>
> **Error 2 — "so the runner's default can move".** `packages/kinetic/__tests__/unit/ranking-default-owners.test.ts`
> holds that an option has **one** default and the engine owns it: a runner that declares its own copy fails
> "declares every shared default by NAME rather than repeating it". The first draft of the CLI added
> `DEFAULT_FSE26_FAILURE_CONTAINMENT_SCOPE` to `benchmarks/src/fse26-cli.ts` and the census refused it. The
> refusal is right for a reason beyond style: a second copy publishes the arm's number under a name its owner does
> not hold, and no reader of the artifact can tell afterwards.

Consequences, stated rather than implied:

1. **The published FSE'26 cell moves to 1 186 (83.40 %)** because its dispatch states the flag, and the artifact
   prints the token. A run that does not pass it reads 1 156 and says nothing about the reach — which is exactly
   one number, not two under one name.
2. **The RCAEval cells do not move**, and this is now a measurement rather than a caution: identical outcomes on 735
   cases over six protocols. Their runner does not pass the flag, so they read `adjacent`, and the two states agree
   there anyway.
3. **The configuration line renders the reach CONDITIONALLY**, on the rule every other non-boolean field follows: it
   appears only when the effective value deviates from `DEFAULT_FAILURE_CONTAINMENT_SCOPE`. With the default
   unchanged, "absent" names exactly one population (1 156) and 1 186 always carries its token. After iteration
   503 the default is `'global-measured'`, so "absent" names the wide reading and the **narrow** arms carry the
   token instead.
4. **Any published ablation row whose `failureContainment` pole was `1`** was measured with the narrow traversal and
   is still the `adjacent` reading. Re-running such a row with the flag measures a different pass and must carry it.
   The ablation battery builds its options in code from the engine defaults, so it was the `adjacent` pole (the
   engine default is `'global-measured'` since iteration 503, so a narrow pole now states the scope explicitly);
   the headline cell is the dispatch's, and the two are labelled differently on purpose.

## 7. The mirror ordering — a caller ranked below its callee (iteration 501)

Both traversals read the pair in ONE ordering: the candidate ranked above is the caller and the candidate ranked
below is the callee, and the pair rule lifts the callee. That is the read the failure-flow model was written for —
a callee whose own calls did not account for its inbound failures is the source — and it is why `liftCallers` and
`invertAdjacent` carried `if (from > to)` / `edge(upper → lower)` from the start.

It is also the wrong ordering for a request-corruption fault. `HTTPRequestReplaceMethod` injects at a CALLER:
`loadgenerator → ts-ui-dashboard → ts-verification-code-service` sends malformed method shapes from a service that
ranks BELOW the callee it corrupted, every failed call is reported against that callee, and the pair rule was never
asked about it. Read on the 42 `HTTPRequestReplaceMethod` misses of the published configuration: **37 of 42 carry
the ground truth (`ts-ui-dashboard`) as their single `sourceFed` subject**, and 36 of 42 have exactly two flow
subjects. The evidence was present; the rule's ordering never reached it.

| arm (1 422 cases, profile `d13793d135e3900e`, `--failure-containment-scope global-measured`) | Top@1 | Top@3 | Top@5 | gained / lost | verdict |
| --- | ---: | ---: | ---: | ---: | --- |
| shipped `absolute` (control) | 1 207 (84.88 %) | 1 311 | 1 339 | — | control |
| `either` gate (iteration 500) | 1 257 (88.40 %) | 1 333 | 1 353 | 50 / 0 | accepted |
| unrestricted mirror | 1 204 (84.67 %) | 1 313 | 1 344 | 9 / 12 | refused: 12 victims demoted |
| mirror + `novelOut > 0` | 1 216 (85.51 %) | 1 313 | 1 344 | 9 / 0 | accepted on base; loses 3 on `either` |
| **mirror + both licences** | **1 216 (85.51 %)** | **1 314** | **1 344** | **9 / 0** | **accepted** |
| `either` + mirror + `novelOut > 0` | 1 263 (88.82 %) | 1 335 | 1 358 | 9 / 3 | refused: 3 pure sources lifted |
| **`either` + mirror + both licences** | **1 266 (89.03 %)** | **1 336** | **1 358** | **9 / 0** | **accepted** |

Every gain of every arm is `HTTPRequestReplaceMethod` — 148/190 → **157/190** — and no other family moves. The
unrestricted arm's twelve losses are `HTTPRequestAbort` (4), `HTTPResponseAbort` (2), `HTTPResponseReplaceCode` (2),
`HTTPRequestReplacePath`, `HTTPRequestReplaceMethod`, `HTTPResponsePatchBody` and `HTTPResponseReplaceBody` — each a
caller ranked below its callee whose `novelOut = 0`: a propagating victim, not a source.

### 7.1 The two licences the mirror lift needs

The residual alone cannot tell a corrupting caller from a victim reporting its callee's failures, because the flow
is symmetric in the count. Two measurements, both required, close it:

1. **`callerFlow.novelOut > 0`** — the channel charged the caller at least one outbound request shape the edge had
   never carried. Without it the mirror arm demotes twelve propagating victims (the table's third row).
2. **`callerFlow.knownIn + callerFlow.novelIn > 0`** — the caller itself carries measured inbound failures. On the
   `either` arm the first licence alone lifts three cases whose failing edge is `loadgenerator → ts-ui-dashboard`:
   `ts-ui-dashboard(0, 0, N, 0)` has novel outbound shapes but NO inbound evidence, because the external client
   makes no failing inbound rows. Its `novelOut` is the callee's late response, not a request it malformed. The
   three cases (`ts4-ts-ui-dashboard-request-delay-2bcxkf`, `ts5-ts-ui-dashboard-response-delay-5lz6hf`,
   `ts5-ts-ui-dashboard-response-replace-code-fsnppw`) are the `either` arm's only interactions with the mirror,
   and the second licence restores all three. The forward lift needs no such licence: the candidate it promotes is
   the callee whose own calls did not account for its inbound failures, which is the original 289 reading.

### 7.2 Implementation and tests

- `invertAdjacent` asks both `failingEdges.get(failureEdgeKey(upper, lower))` and
  `failingEdges.get(failureEdgeKey(lower, upper))` and applies `qualifies` or `qualifiesReversed` respectively.
- `liftCallers` branches on `from < to` (forward: lift the callee) and `to < from` (mirror: lift the caller).
- `qualifies` (forward) and `qualifiesReversed` (mirror) both delegate to one `pairQualifies` predicate, which
  takes the graph roles (`caller`, `callee`), the ranked positions (`upper`, `lower`) and the `mirror` flag; the
  rise check, the residual comparison, the relay refusal and `requireMeasured` cannot drift between directions.
- `src/tree/__tests__/unit/failure-containment.test.ts`: five tests under `the mirror ordering — a caller ranked
  below its callee` cover the lift, both refusals (`knownOnly`, `pureSource`), the wide (`global-measured`)
  traversal and the degenerate-relay plus unmeasured refusals; the pre-existing "no direct edge" fixture moved to
  an unrelated pair because `b → a` is now a legal mirror direction.
- The golden half was re-read on battery `51319386312` at `061208a2`: the mirror lift is live there through
  `invertAdjacent`, and the nine cells are identical to the anchor (RE1 345/375, RE2 249/270, RE3 72/90).
- The engine default gate moved to `either` in iteration 502 (`docs/failed-edge-gate.md` §15); the mirror lift
  rides the `failureContainment` pass and is inert until a run names a containment scope that reaches it
  (`global-measured` on FSE'26; `adjacent` on RCAEval, where the nine cells were just read back unchanged).



## 8. The engine default moves to `global-measured` (iteration 503)

The flag became the default once both halves had been read under it. `DEFAULT_FAILURE_CONTAINMENT_SCOPE`
moves `adjacent -> global-measured`; no ranking term changes, only which pairs the containment pass may
compare on a run that does not name a scope. Until this iteration a product run that passed no flag read
1 246 where the published RCABench cell read 1 266 — one engine, two answers, a flag apart.

**What it is worth on the shipped configuration** (1 422 cases, profile `d13793d135e3900e`, gate `either`,
mirror licence in). The narrow pole was re-run on the shipped gate rather than inherited from the
iteration-313 comparison, because the `either` gate admits boundary pairs the traversal reaches differently:

| arm | `Top@1` | `Top@3` | `Top@5` | gained / lost |
| --- | ---: | ---: | ---: | ---: |
| `adjacent` + `either` (explicit flag) | 1 246 (87.62 %) | 1 320 | 1 346 | — |
| `global-measured` + `either` (shipped default) | **1 266 (89.03 %)** | **1 336** | **1 358** | 20 / 0 |

The 20 gained: `HTTPRequestReplaceMethod` 8, `NetworkPartition` 4, `NetworkBandwidth` 3, `JVMException` 3,
`NetworkLoss` 1, `NetworkCorrupt` 1, and none lost. Without `either` (absolute bar) the same comparison was
+9 / 0 — 1 207 -> 1 216 — so most of the scope's value is only unlocked with the union gate: the two
changes compound, they do not merely add.

**The golden half was read back on the new default before the constant moved.** Dispatch battery
`51352884041` on branch `scope-default-503` (`5edce78c`), the workflow's own configuration with no knob
overrides: RE1 345/375 (92.0 %), RE2 249/270 (92.2 %), RE3 72/90 (80.0 %), total **666/735 (90.61 %)** —
nine cells 113/119/113, 84/89/76, 26/24/22, identical to the anchor. The default therefore reproduces both
published boards: the RCABench cell by construction and the RCAEval cells by measurement.

**The release surface after the move.** `formatFSE26ConfigLine` prints the scope only when it deviates from
`DEFAULT_FAILURE_CONTAINMENT_SCOPE`, so the shipped line omits it and an `adjacent` or `global` arm carries
the token. `.github/workflows/fse26-benchmark.yml` still states `--failure-containment-scope global-measured`
(one configuration, stated explicitly so the invocation reads as what it runs); the ablation battery, which
builds its options in code from the engine defaults, now takes the wide reading and a narrow pole names
`adjacent` explicitly.

**What the tests pin.** `failure-containment-reach.test.ts` fixes the default value and the wide ordering;
`containment-replay.test.ts` pins the default scope and the disagreement an explicit `adjacent` chain
produces; `fse26-report.test.ts` pins the conditional token (absent at default, printed for the two
deviations); `failure-containment.test.ts` adds the malformed-key case — a self-loop, a non-adjacent pair
and a malformed key cannot invert anything, because a key that does not name two distinct ranked candidates
is not a pair.

## 9. Novel-origin recognition and containment protection (iteration 504)

The reach pass reaches the novel-shape origin; the direction term had no per-candidate credit for it and the
latency containment pass could demote it below its own callee. Iteration 504 adds both halves:
`novelOriginSubjects` (called subject with `>= half` of its outgoing credited rise novel-shaped; 166/166
labelled truth on the 1 422-case corpus) is paid the direction weight on its own, and is passed to the
containment sweep as `protectedCallers`, whose qualified refusals are named `novel-origin`.

| arm | Top@1 | Top@3 | Top@5 | gained / lost |
| --- | ---: | ---: | ---: | ---: |
| iteration 503 shipped default | 1 266 (89.03 %) | 1 336 | 1 358 | — |
| **iteration 504 (novel-origin credit + protection)** | **1 296 (91.14 %)** | **1 349** | **1 365** | **30 / 0** |

All gains are `HTTPRequestReplaceMethod`; the golden half is unaffected because its directional evidence has no
novel channel. Details in `docs/failed-edge-gate.md` §16 and `docs/containment-order.md` §23.
