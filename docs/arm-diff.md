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


## 3. Why nothing moved — the edit changes edges, not reachability

The alias **does** change the graph, and the change is not subtle. On `rcaeval-re1_re1tt_ts-order-service_delay_4`,
whose 64-node service set is a real case's, building with the rule off and on gives 82 edges against 109: 35 pairs
added, 8 dropped, provenance 51 exact + 31 ring-connect against 82 exact + 27 ring-connect. The entry's fan-out is
restored, and the ring edge it no longer needs is withdrawn.

What the alias does **not** change is **reachability**. Taking the transitive closure of each arm's case graph; for
every TrainTicket case in the recorded corpus:

| suite | TrainTicket cases | cases whose closure differs | of those, differing on a pair that does not touch the entry |
| --- | --- | --- | --- |
| RE1 | 125 | **0** | 0 |
| RE3 | 30 | **0** | 0 |

The graph is already connected enough that the entry reaches the same set of nodes through the ring and the other
declared edges; adding its direct fan-out changes which edge a path starts with, not which nodes are reachable from
which. Every instrument in the engine — including `containmentOrder`, the pass that permutes the published list — reads
reachability, so **an edit that leaves the closure fixed cannot produce a different ranking**, and the two arms'
dumps are byte-identical (`md5 8cc645a7…` `RE1`, `5a1544ec…` `RE2`, `db2a0224…` `RE3`, and the same for both no-inject dumps):
same answers, same term vector, same everything. A zero accuracy delta could be a wash of offsetting moves; an
identical file cannot be.

That also disposes of the first explanation I reached for, which the record refutes: `RE1` ships **no traces at all**
(`[trace] No trace data available for 125 cases` on all three systems), so on that suite there is no augmentation to
subsume the alias, and the alias's edges are in the graph the engine ranks. The closure argument covers `RE1` without
it, and covers `RE2`/`RE3` — where the graph is pruned to observed edges (218 → 41) — as well.

## 4. What this refutes, and what it leaves open

- **Refuted: "TrainTicket's error is an edge-coverage problem."** The rule restores the edges the corpus never saw, and
  not one of the 1 200 measured case answers moves — on either axis, in either suite. Raising the graph's topology
  fidelity is not a route to the TrainTicket cells at the shipped settings.
- **Refuted: the first explanation I reached for.** That the trace augmentation subsumes the restored edges is true of
  `RE2`/`RE3`, whose graphs are pruned to observed edges (218 → 41), and false of `RE1`, which carries no traces at
  all and still does not move. An explanation that needs the traces to be present to explain a suite that has none is
  not an explanation.
- **Established: a graph edit is invisible unless it moves reachability.** That is a testable filter, and it is cheap:
  build each case's graph twice, take the closure, diff. It costs no dispatch, and it should be run *before* paying for
  one — the rule under test passed the edge count and failed this one.
- **Open: is `containmentOrder` reading closure or direct edges?** If it reads closure, this document is the whole
  explanation. If it reads direct edges, then the edit did change its inputs and the order still did not move, which
  would mean the pairs it reorders never involve the entry — a second fact, not the same one. The two are separable
  **without a dispatch**, and that separation is the next step.

  One correction, because the first draft of this paragraph said "offline on the recorded dumps" and the dumps do not
  carry what the pass reads: `containmentOrder` inverts a parent/callee pair on the **per-edge latency excursion** each
  service's post-injection median puts outside its fault-free band. Those excursions come from the case's own spans, so
  the replay needs each case's `metrics.json` and `traces.csv` — the corpus files, not the candidate lists. It stays
  ¥0 and it still needs no runner-wide run: one case at a time is a valid read, and the first ten would settle it.

**Pre-registered next step.** On the 155 recorded `RE1`+`RE3` TrainTicket cases, replay `containmentOrder` from each
arm's graph over the case's own excursions and candidate list, and compare the permutations it produces, entry-adjacent
pairs included. The instrument is `packages/tree/src/pruning/pruner.ts`; the input is the corpus cache the benchmark
runners already hold.
**Predicted direction:** identical permutations on all 155, which makes "the pass reads closure" the explanation and
closes the graph axis. **Falsifier:** a case whose permutations differ — the pass then reads direct edges, the zero
movement has a different cause, and the cause is a defect in what I believe the pass reads.

## 5. What was added

| file | change |
| --- | --- |
| `benchmarks/src/arm-diff.ts` | **new** — the paired four-way split, the two reachability columns, four refusals (dropped case, invented case, twice-carried case, edited truth) |
| `benchmarks/src/run-arm-diff.ts` | **new** — reads a directory of dumps per arm; refuses a truncated one |
| `benchmarks/__tests__/arm-diff.test.ts` | **new** — 21 tests, each fixture disagreeing in exactly one way, plus four refusals (dropped case, invented case, twice-carried case, edited truth) and the empty population; 100 % statements/branches/functions/lines |
| `benchmarks/vitest.config.ts` | `arm-diff.ts` registered in the coverage population |
| `docs/arm-diff.md` | this document |

No engine file changed, no weight moved, and no default flipped: the knob stays off, and it now has a measured reason
to stay off rather than an unmeasured one.
