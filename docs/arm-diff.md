# The alias A/B — a graph repair the ranking cannot see

**Status: measured, default unchanged (still off).** Iteration 452 added a dataset-alias rule: the corpus spells
TrainTicket's entry `ts-ui-dashboard` while the topology spells it `ts-ui`, so 36 declared out-edges of the entry were
dropped in all 245 TrainTicket cases and the entry was ring-connected as if it were an unknown service. The rule was
shipped **off** with an A/B dispatch under `anomaly_knobs=graphaliases=1|0`, and this document is that A/B read on the
artifacts both arms uploaded.

## 1. The test as pre-registered

> **Direction:** the TrainTicket cells move UP, `RE3:TrainTicket` first.
> **Falsifier:** a TrainTicket cell that moves down, or none that moves at all.

The arms were dispatched over one commit (`631a0c0`), one corpus and one set of weights; the only difference is the
knob. The control arm is the shipped configuration, and it reproduces the published cells exactly (`RE1` 92.0 %,
`RE2` 92.2 %, `RE3` 80.0 %; 666/735 = 90.61 %), which is what makes it a control rather than a second treatment.

## 2. The measurement

`benchmarks/src/run-arm-diff.ts` pairs the two dumps case by case. Every cell, both axes — the shipped `inject_time`
boundary and the boundary-free arm the workflow also runs:

```
cell                       n   ctl   trt  delta  both  gave  cost   net  neither  unreach reachChg  unj
RE1:OnlineBoutique       125   113   113     +0   113     0     0    +0       12        0        0    0
RE1:SockShop             125   119   119     +0   119     0     0    +0        4        2        0    0
RE1:TrainTicket          125   113   113     +0   113     0     0    +0       12        0        0    0
RE2:OnlineBoutique        90    84    84     +0    84     0     0    +0        3        3        0    0
RE2:SockShop              90    89    89     +0    89     0     0    +0        0        1        0    0
RE2:TrainTicket           90    76    76     +0    76     0     0    +0       14        0        0    0
RE3:OnlineBoutique        30    26    26     +0    26     0     0    +0        1        3        0    0
RE3:SockShop              30    24    24     +0    24     0     0    +0        6        0        0    0
RE3:TrainTicket           30    22    22     +0    22     0     0    +0        8        0        0    0
— total                735   666   666     +0   666     0     0    +0       60        9        0    0
control 90.61% (666/735)  treated 90.61% (666/735)  net +0 cases  (gained 0, lost 0)
```

Every cell is `+0`, and the split says why that is a measurement rather than a rounding: `gave` and `cost` are both
zero on all 735 cases, so no case moved in either direction. The `unreach` column is the corpus's own floor — the nine
cases whose truth is not among the candidate nodes (`docs/pass-ledger.md` §2.4) — and `reachChg` is zero, which is the
first sign that the graph edit did not even change what was reachable.

**One caveat the table states against itself.** `reachChg` is not zero on SockShop (2 in `RE1`, 1 in `RE2`), and the
alias cannot touch SockShop: its entry is spelled `front-end` in both the corpus and the topology, so the rule is a
no-op there by construction and a test pins that. What moved is therefore not the knob but the **semantic alignment
service**: each arm asked the embedding API to resolve its unmatched services independently, and a case whose truth was
a candidate in one arm was not in the other. No accuracy moved with it, and the effect is confined to the `unreach`
column, but it is the one place where "the arms differ in exactly one thing" is an assumption rather than a
measurement — a paired design over a network-backed resolver never gets that for free.

The boundary-free arm — the same computation with `inject_time` switched off, which is `83.95 %` rather than
`90.61 %` and therefore a genuinely different regime:

```
cell                       n   ctl   trt  delta  both  gave  cost   net  neither  unreach reachChg  unj
RE1:OnlineBoutique       125   105   105     +0   105     0     0    +0       19        1        0    0
RE1:SockShop             125   117   117     +0   117     0     0    +0        6        2        0    0
RE1:TrainTicket          125   101   101     +0   101     0     0    +0       24        0        0    0
RE2:OnlineBoutique        90    82    82     +0    82     0     0    +0        5        3        0    0
RE2:SockShop              90    86    86     +0    86     0     0    +0        2        2        0    0
RE2:TrainTicket           90    69    69     +0    69     0     0    +0       21        0        0    0
RE3:OnlineBoutique        30    24    24     +0    24     0     0    +0        3        3        0    0
RE3:SockShop              30    18    18     +0    18     0     0    +0       12        0        0    0
RE3:TrainTicket           30    15    15     +0    15     0     0    +0       15        0        0    0
— total                  735   617   617     +0   617     0     0    +0      107       11        0    0
control 83.95% (617/735)  treated 83.95% (617/735)  net +0 cases  (gained 0, lost 0)
```

That is **1 470 paired case answers** across two regimes — one where the ranking is anchored to the injection boundary
and one where it is not — and the count of cases that moved is zero in both.


## 3. Why nothing moved — the pass that reads edges had no band

The alias **does** change the graph, and the change is not subtle. On `rcaeval-re1_re1tt_ts-order-service_delay_4`,
whose 64-node service set is a real case's, building with the rule off and on gives 82 edges against 109: 35 pairs
added, 8 dropped, provenance 51 exact + 31 ring-connect against 82 exact + 27 ring-connect. The entry's fan-out is
restored, and the ring edge it no longer needs is withdrawn.

The first explanation this document carried was that the edit left the **transitive closure** fixed, and that "every
instrument in the engine reads reachability". **The second half of that sentence is false, and it is the half the
conclusion rested on.** `inspectContainmentOrder` reads `edges` — a set of direct `from→to` keys — and consults it for
**adjacent positions only**; it never takes a closure. Three tests now say so in the pass's own vocabulary
(`packages/tree/__tests__/unit/containment-order.test.ts`, "direct edges, not reachability"): a caller that reaches the
callee only through an intermediate is **not** inverted however far outside its band the callee sits; the same pair
**is** inverted once the direct edge is declared; and a path running the other way licenses nothing.

What is true is that the closure is identical on **245 of 245** TrainTicket cases — a real measurement, retained here as
a fact about the graph rather than as the explanation. It would have predicted the same zero if the pass had been
running. It was not.

**The pass cannot run on this corpus.** `containmentOrdered` returns the fusion's order untouched unless the graph
carries `containmentExcursions`, and the pruner builds that map only when it is handed a fault-free profile:

```ts
const containmentExcursions =
  this.options.faultFreeProfile !== undefined ? latencyExcursions({ metrics, profile, injectTimeMs }) : undefined;
```

The RCAEval runner is never given one — `--fault-free-profile` is on the census's refused-by-design list, because a
dispatch that could name a path could name one fitted on a different corpus. So every RCAEval artifact ever published
*says so*, on its own configuration line, and it has said so all along:

```
containmentOrder=true failureContainment=true containmentExcursions=absent
```

That line is in all three control artifacts of this A/B (`rcaeval-re1/2/3-results.txt`) and in every earlier run: the
switch is ON, the input is ABSENT, and the cells look exactly like a pass that ran and changed nothing. **I read the
cells and not the line**, which is the error this iteration records.

The second relational pass, `flowOrdered`, is not the explanation either: it inverts a pair only when the case's own
failed-call record licensed it, and a topology-declared edge that carried no traffic in the case has no row in that
record — `failedInterfaces` is built from observed calls, so an edge the corpus never saw cannot appear in it.

So the two dumps are byte-identical (`md5 8cc645a7…` `RE1`, `5a1544ec…` `RE2`, `db2a0224…` `RE3`, and the same for both
no-inject dumps) for a reason that has nothing to do with the alias: **the only pass that could have read its edges was
not running, and the other one requires evidence the edge does not have.**

## 4. What this refutes, establishes, and pre-registers

- **Refuted: "TrainTicket's error is an edge-coverage problem."** The rule restores the edges the corpus never saw, and
  not one of the 1 470 paired case answers moves. Raising the graph's topology fidelity is not a route to the
  TrainTicket cells at the shipped settings.
- **Refuted: this document's own explanation, one iteration old.** "Every instrument in the engine reads reachability"
  is false for the containment pass, which reads direct edges. The closure measurement stands; the inference from it
  does not. A later reader should take the closure table as a graph fact and not as the reason for the zero.
- **Refuted: the trace-subsumption story.** It is true of `RE2`/`RE3`, whose graphs are pruned to observed edges
  (218 → 41), and false of `RE1`, which carries no traces at all (`[trace] No trace data available for 125 cases`) and
  still does not move.
- **Established: an edge edit is invisible unless a pass that reads edges can run.** Two necessary conditions, both
  cheap to check before paying for a dispatch: the edge must be *read* (a pass whose input exists), and it must carry
  the *record* that pass requires (an observed failed call, a measured excursion). The rule under test passed an edge
  count, a closure diff and a byte diff and still could not have mattered.
- **Established, and the number this iteration exists for: the containment pass has contributed nothing to 90.61 %.**
  Where a band does exist — the FSE'26 corpus — the same pass is worth **+2.95 pp Top@1** (1 073 → 1 115, 47 gains and
  5 losses; `docs/containment-order.md` §4). On RCAEval it is a no-band configuration, so the published 666/735 is a
  measurement of the engine **without** its largest relational term. That is not a claim about what the pass would be
  worth here; it is a statement about what the number contains.
- **Pre-registered next — one dispatch, ¥0.** Build a fault-free band for the RCAEval corpus (per system, because
  `orders` names a service in two of them), resolve it **per cell** rather than per run — a band is a property of
  (system, service, channel), so one band per system is the same band for every case of that system — and hand it to
  the runner behind a knob. Dispatch `RE1` first. **Predicted:** the TrainTicket cells move, and the direction is
  positive on the FSE'26 evidence. **Falsifier:** byte-identical dumps at a band that was actually built and read — which
  would mean the excursions are empty for a second reason, and that reason is the next investigation.
  **Kill rule:** the census entry for `--fault-free-profile` is removed with its reason recorded, because the new path
  is derived from the corpus digest rather than named by a dispatch — the distinction the entry itself already draws.

**Status of that pre-registration (iteration 457).** Executed, with one change of estimator. ``--fault-free-band
corpus`` estimates one band per CELL rather than one per system: the suite decides the window's length (720 s on RE1's
OnlineBoutique and SockShop, 960 s on its TrainTicket, 1 440 s on RE2/RE3, 1 800 s on RE3's TrainTicket), and a band's
scale is a WITHIN-window dispersion, so pooling two resolutions would average two statistics and call it one. The knob
is a MODE (`off` | `corpus`) rather than the path this section predicted, and that is the same distinction the census
entry draws: a word that can only mean "the corpus this run reads" cannot name a stale file, so the pass becomes
measurable here without removing the refusal the kill rule was prepared to remove. Design, refusals, prediction and
falsifier: `docs/cell-band.md`.

## 5. What was added

| file | change |
| --- | --- |
| `benchmarks/src/arm-diff.ts` | **new** — the paired four-way split, the two reachability columns, four refusals (dropped case, invented case, twice-carried case, edited truth) |
| `benchmarks/src/run-arm-diff.ts` | **new** — reads a directory of dumps per arm; refuses a truncated one |
| `benchmarks/__tests__/arm-diff.test.ts` | **new** — 21 tests, each fixture disagreeing in exactly one way, plus four refusals (dropped case, invented case, twice-carried case, edited truth) and the empty population; 100 % statements/branches/functions/lines |
| `benchmarks/vitest.config.ts` | `arm-diff.ts` registered in the coverage population |
| `packages/tree/__tests__/unit/containment-order.test.ts` | **added** — "direct edges, not reachability" (3 tests): a transitive relation licenses nothing, the same pair inverts once the direct edge exists, and a reversed path licenses nothing either |
| `docs/arm-diff.md` | this document |

No engine file changed, no weight moved, and no default flipped: the knob stays off, and it now has a measured reason
to stay off rather than an unmeasured one.

**Revision note.** §3 and §4 were rewritten after the first version of this document shipped. The first version said
the edit could not matter because it left the transitive closure fixed and "every instrument reads reachability". The
containment pass does not read closure, and on this corpus it was not running at all — the configuration line of every
artifact says `containmentExcursions=absent`. The corrected account is in §3; the closure table is kept as a graph
fact, demoted from explanation to footnote, because a reader comparing the two versions should be able to see what
changed and why rather than find the earlier claim quietly deleted.
