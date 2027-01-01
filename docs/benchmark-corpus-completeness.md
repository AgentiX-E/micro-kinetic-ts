# The corpus a claim is weighted by — RE2 was ranked 50 of its 90 cases per system

**Status:** defect found, repaired (`b5f0951`) and **re-measured** (run `37872246084`). The corpus now is the
benchmark; §6 carries the acceptance, §7 the law.

## 1. What the benchmark contains

Verbatim from RCAEval's own repository (read 2026-10-09; the paper is `arXiv:2412.17015`, its Table 2):

| dataset          | system                                     |        cases | fault types                         | logs    | traces              |
| ---------------- | ------------------------------------------ | -----------: | ----------------------------------- | ------- | ------------------- |
| RE1-OB / SS / TT | Online Boutique / Sock Shop / Train Ticket | **125 each** | cpu, mem, disk, delay, loss         | **N/A** | **N/A**             |
| RE2-OB / SS / TT | as above                                   |  **90 each** | cpu, mem, disk, delay, loss, socket | Yes     | Yes / **N/A** / Yes |
| RE3-OB / SS / TT | as above                                   |  **30 each** | f1…f5 (OB) / f1…f4 (SS, TT)         | Yes     | Yes / **N/A** / Yes |

**735 = 375 + 270 + 90**, which is the population PRISM reports 68% on and the population every claim in this
repository is written against.

Two of these rows this repository had already measured without having read the page: **SockShop carries no
traces in RE2 or RE3**, which the input census reports as `capped spans 0 … STARVED` on exactly those two
cells, and **RE3-SS has four fault types**, which its per-fault-type table shows as `f1 f2 f3 f4`.

## 2. What we ranked

`benchmark-rcaeval.yml` passed `--max-cases 50` to **three** RE2 invocations — the published cells, their
no-inject fidelity control, and the ablation that produces the ledger. RE1 and RE3 were never capped. So the
corpus was

| suite     | published |  ranked |   share |
| --------- | --------: | ------: | ------: |
| RE1       |       375 |     375 |    100% |
| RE2       |       270 | **150** | **56%** |
| RE3       |        90 |      90 |    100% |
| **total** |   **735** | **615** | **84%** |

and 120 RE2 cases — 40 of each system's 90 — were never ranked.

**The composition of that sample is now measured, and the inference an earlier draft made was false.** The
per-fault-type cells in the study's own artifact print their case counts, and on the capped corpus RE2's six types
held **27, 27, 27, 27, 24, 18** case-reps (150 in total) — so the sample was neither the "9 of each type's 15" an
earlier draft asserted, nor any designed sample. On the corrected corpus the same six cells read **45, 45, 45, 45,
45, 45** (270), i.e. exactly **15 per fault type per system** — the dataset's own `90 = 6 × 15`, and the first RE2
population this repository has held whose fault types are balanced. Two consequences: the earlier inference is
**removed rather than softened**, and the study's `AVG`/`CW` columns stop disagreeing on RE2 (79.8 vs 79.3 capped;
83.7 vs 83.7 full) — which also falsified an unrelated line in that artifact's header (§5.3).

## 3. The claim it fed

**One cause, two published consequences.**

1. **The fold.** `docs/sota-comparison.md` derives the headline with the _dataset's_ sizes:

   ```
   (375 x 0.803 + 270 x 0.798 + 90 x 0.587) / 735 = 0.7738
   ```

   The `0.798` is the three RE2 cells' mean — computed from **150** cases — and it is multiplied by **270**. A
   fold weighted by a corpus it did not rank is not a measurement of that corpus; it is an extrapolation wearing
   a measurement's clothes.

2. **The head-to-head.** `docs/prism-head-to-head.md` prints that same 150-case mean in a column its own header
   labels **"engine (golden)"**, beside a competitor evaluated on all 735, under the sentence _"Cases: 735
   discovered, 735 evaluated"_ — which is the PRISM runner's own line and describes the PRISM side. Its
   headline comparison, _"PRISM 78.9% vs ours 77.4% on the identical 735 cases"_, therefore compared **735
   against 615**.

**Neither number is a lie and neither is a measurement.** The competitor's 68% is over 735; what we cannot say
is what our own number would be over the same 735 — and that is the only comparison worth optimizing against.

## 4. Why all three invocations had to move

The no-inject invocation is the **fidelity control** for the published one (what the injection anchor
contributes), and the ablation's RE2 baseline is the ledger's reference row. Removing the cap from the
published cells alone would have left the control comparing a full corpus against a subset, and the ledger
measuring a corpus the cells are not published on — which is the _same_ defect one level up, and precisely what
iteration 72 repaired when it bought the study's 14-of-14 parity with the published cells.

## 5. The repair, and what holds it

Three `--max-cases 50` arguments are removed, with the reason at the call site. The ablation's
`timeout-minutes` moves 90 → 180, because the bound follows the corpus: `ablation-re2` measured **54.3 min** at
150 cases, the full 270 is 1.8x the case-runs, and a bound a WORKING job exceeds classifies a healthy run as
STUCK. `scripts/test_golden_run_landing.py`'s fixture is the record of that bound and moves with it — for
`ablation-re2` only.

### 5.1 The corpus did not fit, and that is what the cap was really about

The first run carrying the repair **did not finish**: `rcaeval-re2` died with `FATAL ERROR: Reached heap limit —
Allocation failed — JavaScript heap out of memory` (exit 134) after completing OnlineBoutique and SockShop,
and its dependent ablation was skipped. Ninety cases per system do not fit the runner's 12 GB heap where fifty
did.

**The heap's dominant term is the logs.** `tryLoadLogs` parses every row of a `logs.csv` into an object and the
case then holds all of them for the life of a group; RCAEval's RE2 log files run to millions of lines per case
and TrainTicket's are the largest, so the retained array costs on the order of **240 MB per case**. That is the
resource pressure a silent `--max-cases 50` had been absorbing — **a workaround for a bookkeeping cost the
ranking never reads, promoted into a claim about the benchmark.**

The repair is a filter in the ONE assembly owner (`assembleRCAEvalCase`), so the golden, the study and the
weight search all get it: the assembled case retains only rows whose level is `ERROR` or `FATAL`. It is
**provably inert rather than argued to be** — every consumer of a case's logs discards a non-error row before
reading anything else from it, which is five ranking loops in `packages/tree/src/pruning/ranking-signals.ts`
plus this repository's own log diagnostics, and `corpus-owner.test.ts` asserts that of the **consumers** rather
than of the filter, so a future signal that reads an INFO row breaks the invariant where it is written.

The LOADER is untouched: parsing every row, deriving severity from the message (RCAEval ships no level column)
and normalising the timestamp units is its contract, its own suite asserts it, and it is what the filter reads.
`logRowsRead` carries the pre-filter count so the `N cases with logs` diagnostic keeps its meaning — counting
the retained array would report "cases with ERROR/FATAL logs" under a label that says something else.

`benchmarks/__tests__/benchmark-rcaeval-trigger.test.ts` holds three things:

- **An absence**: no `run-rcaeval.ts`/`run-ablation.ts` invocation in this workflow may carry `--max-cases`.
- **A count**: exactly three RE2 invocations, so removing the cap from the published run and leaving it on the
  control cannot pass as a fix.
- **An exact set** for the workflows that may still SAMPLE — the four probes/sweeps, each of which states its
  own `max N cases` in its artifact. The check reads **invocations**, not file text: its first version scanned
  the whole file, and the comment explaining why the flag is gone made `benchmark-rcaeval.yml` a member of its
  own sampler list. _A count of a syntactic form is not a statement about a group._

And the dispatch-surface census, which the cap removal broke, now carries the decision as a **DIRECTION**:
`--max-cases` is required reachable from the FSE'26 dispatch and **required unreachable** from the RCAEval
benchmark. A future commit that re-adds a cap to this side fails that assertion instead of passing as an
omission.

**RE1 and RE3 are the control for the change**: the corpus grows for RE2 alone, so their cells must not move.
A movement there is the signal that something other than the corpus changed.

### 5.2 A fourth defect, found while verifying the third: the discovery walk is unsorted

`discoverAllCases` in both runners walks `readdirSync` breadth-first and **unsorted**, so `--max-cases N` took
_whatever the filesystem yielded first_. The capped sample's case SET was therefore arbitrary, and it could differ
between two machines evaluating the same suite.

This is why the capped suites were never reproducible at the case level while the uncapped ones were: the nine
cells are means, and a mean is order-independent. Removing the cap retires the question for the published cells,
and the sort is **deliberately not folded into this commit**, because it is **not a no-op**. The `selfLearning`
rows share a calibrator across cases, so the order in which cases are presented is part of what those rows
measure — a fix that silently reorders training is a change to a measurement, and it gets its own run.

> **Correction, iteration 448 (2026-12-13).** The `selfLearning` rows are gone: the flag reached no engine
> argument, so the rows it labelled measured the configuration printed above them. *"A fix that silently reorders
> training is a change to a measurement"* was the right instinct and there was no measurement to change — the
> training updated weights no ranking read. The sort still ships, and the battery now refuses a row that repeats
> another's configuration.


### 5.3 A fifth defect, found by the re-run: the artifact's header described the defect, not the corpus

The study prints its own legend above the results table:

```
AVG = per-system mean over FAULT TYPES (the published convention; the nine cells are in it).  CW = per-system mean over CASES.
They coincide only where every fault type holds the same case count, which is RE1 alone.
```

That second line was **true of the capped corpus** and the correction made it **false**. On the full corpus RE2's
`AVG` and `CW` both read `83.7%`, with all six fault types at 45 case-reps — so `RE2` is a second suite where the
two folds coincide, and the parenthetical that excluded it is wrong. It said "RE1 alone" because RE2's _arbitrary
50-case sample_ happened not to be balanced (`AVG` 79.8 vs `CW` 79.3), i.e. **the line was a correct description of
the defect and a false description of the benchmark.**

The repair is to stop naming a suite at all: the line now states the rule and points at the per-fault-type cells,
which print their counts and therefore settle it for whatever population the run actually has. _A named answer to
a population question goes stale the next time the population moves; a rule does not._

**And the repair had to be ONE OWNER rather than two edits.** Correcting the table's copy exposed a **second,
independently-worded copy of the same rule** above the PRISM sweep's own frontier table, still reading
`which is RE1 alone` — so the artifact went on printing the falsified claim in one of its two tables. The
statement now lives in `FOLD_CONVENTIONS` and both renderings print it, because two wordings of one fact is the
register's _"a quantity with N implementations is a quantity with no convention"_, in prose.

### 5.4 The fence for §5.3 was itself defeated by the comment explaining §5.3

The absence fence — `expect(RUNNER).not.toContain('which is RE1 alone')` — **failed on its first run**, because
the comment directly above it quotes the phrase in order to explain why it was removed. _A text assertion is
satisfied or defeated by the prose that describes the defect._

This is the second time this repository has paid for exactly this, and the first is already in the register:
`benchmark-rcaeval-trigger`'s sampler check scanned the whole workflow file and thereby matched **the comment
explaining why the flag was removed**, making `benchmark-rcaeval.yml` a member of its own sampler list. So the
repair here is general rather than local: the check reads **comment-stripped** source
(`stripLineComments`, whole-line `//` comments only — not trailing comments and not `//` inside string literals,
so a URL in a literal cannot be mangled), and then the assertion is about the **statement** rather than about the
file.

**The law, for the third time in this repository's own language:** _a count of a syntactic form is not a statement
about a group_ — and it is not a statement about a **statement** either, until the prose around it is removed.

## 6. Measured acceptance (run `37872246084` on `db57ffb`; 10/10 jobs green, 79.3 min)

### 6.1 The nine cells, and the control that tests the repair

| suite                        | OnlineBoutique |  SockShop | TrainTicket | suite mean |
| ---------------------------- | -------------: | --------: | ----------: | ---------: |
| RE1                          |          80.0% |     92.8% |       68.0% |     80.27% |
| RE2 (was 82.4 / 88.9 / 68.1) |      **86.7%** | **92.2%** |   **71.1%** | **83.33%** |
| RE3                          |          80.0% |     45.0% |       51.1% |     58.70% |

**RE1 and RE3 are unchanged, and asserted rather than eyeballed**: their `AC@1` table rows compare equal
line-for-line against the previous run, and the only differing lines anywhere in their artifacts are the wall-clock
duration and the `[log] sample` line (§6.4).

|                                                       | before (615 ranked) |         after (735 ranked) |
| ----------------------------------------------------- | ------------------: | -------------------------: |
| overall, weighted by the dataset's own 375 / 270 / 90 |          **77.45%** |                 **78.75%** |
| contribution of RE1 / RE2 / RE3 to the movement       |                   — | 0.000 / **+1.298** / 0.000 |

The movement is **+1.30 pp and every part of it is RE2** — the prediction the control existed to test. RE2's own
suite mean moved 79.80% → **83.33%**.

### 6.2 What it does to the two claims §3 named

- `docs/sota-comparison.md` reads **78.8%** overall; against the published 68% that is ≈**1.16×**.
- `docs/prism-head-to-head.md` now compares two 735-case measurements: PRISM additive **78.91%** against ours
  **78.75%**. **The 1.5 pp deficit decomposes into 1.30 pp of corpus mismatch and 0.16 pp of engine** — one case
  of 735.

### 6.3 The heap repair, measured — and the projection it refutes

It was asserted inert on the **consumers** before it was measured. The measurement agrees, and sizes what it
removed: RE2-OB's retained entries went from a heap-limit failure to fitting, and RE3's retained volume fell by
one to two orders of magnitude **while its census case count did not move at all** (30/30 before and after):

| RE3 system     | retained entries before |      after |
| -------------- | ----------------------: | ---------: |
| OnlineBoutique |               2,163,430 | **41,401** |
| SockShop       |               2,592,666 | **43,102** |
| TrainTicket    |               1,937,403 | **12,313** |

And the bound: `ablation-re2` was raised 90 → 180 on a projection of 1.8× the case-runs, and measured **52.2 min** —
_less_ than the **54.3 min** it took on the capped 150-case corpus. **The projection was wrong, in the safe
direction, and its error is informative: the heap was the cost, not the corpus.** Doubling the corpus while
ceasing to retain 240 MB per case per suite is _cheaper_ than the capped run was. 180 was then 3.4× the measured
worst case — loose rather than binding, which stays the choice because a bound a working job exceeds misclassifies
healthy work while a loose one only delays detecting a hang. **The multiplier is superseded below; the reasoning
is not.**

**And a third measurement changed the story again.** The next run on the same corpus (`37886983273`, commit
`62bac15`) took **86.3 min** for the same job — with no change to any code path the job measures, since that
commit's edits are three console statements and a field rename. Its siblings moved by under a minute
(`rcaeval-re2` 27.3 → 27.5, `ablation-re3` 31.5 → 32.5, `ablation-re1` 16.9 → 14.3). So `ablation-re2` has been
observed at **52.2 and 86.3 min — a 65% spread**, and the old 90-minute bound would have **killed the second
run**. The 90 → 180 raise was therefore necessary, but for a reason the record did not have: **run-to-run variance
on the heaviest job, not "1.8× the case-runs"**. 180 was then 2.1× the observed worst case. _A bound set from one
measurement is a bound with no margin, and a precedent is not a measurement_ — this repository's own law, here
with a number attached. A future iteration should set this from a distribution (several runs) rather than from the
newest sample.

**That distribution is now n=3, and it is the reason this section is not settled at 2.1×.** The run that
confirmed iteration 76's refactor (`37900344770`, commit `070e9b4`) took **88.1 min** for the same job. The
identical 270-case corpus has now measured `ablation-re2` at:

| run           | commit    | `ablation-re2` | what changed in the job                    |
| ------------- | --------- | -------------: | ------------------------------------------ |
| `37872246084` | `db57ffb` |   **52.2 min** | the heap fix                               |
| `37886983273` | `62bac15` |   **86.3 min** | three console statements, one field rename |
| `37900344770` | `070e9b4` |   **88.1 min** | a fold refactor, provably value-preserving |

**52.2 → 88.1 is a 69% spread on a job whose computation is deterministic**, and the two later runs agree with
each other to 2% while both differ from the first by ~65%. So the variance is not a random walk around a mean;
one of the three observations comes from a different regime — the most likely reading being machine class or
runner-image state, which the artifact does not record and this repository therefore cannot attribute. 180 is
**2.0× the observed worst case**. The honest statement is the one the numbers support: _the bound is set from the
spread, the spread is unexplained, and a tighter bound would need a per-job wall-clock series the workflow does
not currently emit._ Naming that is the follow-up; asserting a cause is not available.

(The first draft of this paragraph said 84.8 min — written from expectation rather than read back from the run's
own job list, and corrected before it was committed. _An unverified figure inside an acceptance record is the
defect the record exists to prevent._)

### 6.4 A third correction: two instruments now print the same word for different quantities

The heap repair changed one instrument's meaning while leaving an identically-worded line in another.
`run-rcaeval.ts` prints `90/90 cases with logs`, counted from `logRowsRead` — the **pre-filter** count, cases whose
file yielded any row. `directional-evidence.ts` prints `logs 21/90`, counted from the retained array — cases with
at least one **readable** row. On RE2-OB those are the same corpus and differ by a factor of four. `TERM_CHANNELS`
decides `logWeight`'s measurability from the second, which is the correct quantity, because a case with no
ERROR/FATAL row contributes nothing to the signal — but **neither label says which quantity it is.** Fixed by
naming the field; see `docs/ablation-input-census.md`.

### 6.5 A correction to the PREVIOUS iteration's headline

Iteration 74 measured `LAT WHOLE FILE` — the run that finally feeds the propagation channel, the one place the
Deng-Yu mathematics enters the ranking — at **+1.9 pp on RE2**, and reported it as that term's first live
measurement. On the corrected 270-case corpus it reads **Δ+0.0**.

The term is **not inert**: it moves RE2-OB 86.7% → 84.4% and RE2-TT 71.1% → 73.3%. But the two movements are
opposite in sign and the published convention's mean absorbs both. Its control (`LAT WHOLE FILE + LAT OFF`)
returns to the baseline **exactly**, so the zero belongs to the channel and not to the corpus row.

**The +1.9 is withdrawn as a statement about the benchmark.** It was a real measurement on a real corpus; it was
not a measurement of the corpus the claim is about. That is this document's own law, applied to the iteration that
wrote it.

## 7. The law

**A benchmark claim cannot be weighted by a corpus it did not rank.** The generalisation is the one this
repository keeps re-learning in new clothes: a summary must be a function of the population that was measured.
Here the population was written down in the _dataset_ rather than the _run_, and nothing failed — no test, no
gate, no artifact — because every artifact printed its own case count and only the prose that folded them read
from somewhere else.

---

## 8. What every case CARRIES — the input census, and the union it used to publish

**Added in iteration 80-81; owner of `scripts/audit_input_schema.py` and its artifact.**

`arXiv:2609.27069`'s second finding is a claim about the INPUT rather than about any method: a _"non-uniform
column schema that silently zeroes telemetry for 250 of 375 RE1 cases"_, with its Table 3 supplying the
mechanism — a raw frame of **51 columns** on Online Boutique against **421–439** and **1180–1446** on Sock Shop
and Train Ticket, so a reader assuming one schema reads nothing for two systems. 250 is exactly 125 + 125.
**Every RE1 number in this repository inherits that claim**, so it was checked against the converted corpus.

The bridge is **per-case**, and that is the mechanism: `convert-parquet-to-json.py` detects the LONG shape
(service / timestamp / value / metric_name columns) and the WIDE shape (timestamp plus `service::metric` columns)
**from each file's own columns**, so no case inherits another's schema. The census is what says so from the
output side, and it is the artifact rather than the code that answers it: **735 of 735 cases carry non-zero
telemetry, 0 degenerate**, RE1 included — **375 of 375**, over all three systems.

### 8.1 The defect this instrument found in ITSELF

Its first version published, per (suite, system), the **UNION** of the service ids a case carries that the
system's topology does not declare — and nothing else. A union cannot distinguish a name present in one case from
a name present in all of them. RE1 OnlineBoutique showed `carts`, `catalogue`, `front-end`, `orders`; RE3
SockShop showed a full Online Boutique service name set. Read as a population that is a **system swap** — and it
was read that way, in this repository, before anyone asked what the per-case distribution was.

It is not a swap. The benchmark run's own artifact settles it: for RE1-OB the engine's top-K candidates are
`cartservice`, `productcatalogservice`, `adservice`, `recommendationservice`, `frontend`, and it reports
`[semantic] 130/1681 services resolved` over 125 cases — **about 13.4 services per case** against the 11 the
topology declares. Each case carries roughly two extra scraped services, which is what a shared scrape leaves
behind; a union of 125 such cases is 10 names whether every case has them or one does.

**So the artifact now publishes both readings**, and the per-case rows themselves:

- `cases_with_foreign` — how many cases carry at least one;
- `foreign_per_case_min / median / max` — the distribution, which is what a union cannot show;
- `foreign_points` and the share of ALL points on those names — because **a name is not a quantity**: a foreign
  service with one row and one with every row are the same entry in a name list and are not the same fact;
- `per_case` — every case's own row, so each group figure can be **re-derived** from the artifact rather than
  trusted;
- `foreign_name_union` — the old number, now **named as what it is**.

**No threshold on the share is a gate.** A foreign name is not by itself a defect — a shared scrape leaves real
telemetry on services a single system's topology does not declare — so there is no share that is a fact. The gate
stays on degeneracy, which does have a definition: `nonzero_services == 0` on a case that HAS services and metric
names is telemetry present in name and silently zero in value, and that is reported as its own class rather than
folded into "empty", because the two have different causes and therefore different fixes.

### 8.2 The law

**A UNION IS NOT A POPULATION.** It is the same law as §7 in a new medium: a summary must be a function of the
population that was measured, and a union of a population is a function of its _support_ only. The pair that
catches it is a count of members beside a distribution over members; either one alone will read as the other.

### 8.3 The measurement, once the union stopped being read as a population

Run `38013486500`, the census artifact's own numbers (the table is what the artifact prints; every group figure is
re-derivable from its `per_case` rows):

| suite | system         | cases | w/ foreign | `names(U)` | **per-case min/med/max** | foreign pts |  **share** |
| ----- | -------------- | ----: | ---------: | ---------: | -----------------------: | ----------: | ---------: |
| RE1   | OnlineBoutique |   125 |    **125** |         10 |            **3 / 3 / 9** |   1,954,369 | **14.87%** |
| RE1   | SockShop       |   125 |    **125** |          4 |                3 / 3 / 4 |     540,343 |     10.19% |
| RE1   | TrainTicket    |   125 |    **125** |         28 |         **28 / 28 / 28** |   7,516,507 | **31.02%** |
| RE2   | OnlineBoutique |    90 |     **90** |          6 |                1 / 2 / 4 |     767,107 |      8.12% |
| RE2   | SockShop       |    90 |     **90** |          4 |                3 / 3 / 4 |   1,432,354 |     14.42% |
| RE2   | TrainTicket    |    90 |     **90** |         33 |             32 / 32 / 33 |  17,830,934 | **37.97%** |
| RE3   | OnlineBoutique |    30 |     **30** |         18 |           **2 / 2 / 18** |     351,604 |     11.56% |
| RE3   | SockShop       |    30 |     **30** |         14 |           **3 / 3 / 14** |     511,555 |     14.25% |
| RE3   | TrainTicket    |    30 |     **30** |         33 |             32 / 32 / 33 |   6,933,850 | **40.72%** |

**Three readings, and the first two are what the union was hiding.**

1. **The union overstates by 3× to 9×.** RE3 OnlineBoutique's union is **18** names while its **median case
   carries 2** — and its **max is 18**, i.e. exactly one case carries the whole Online Boutique set. That single
   case is what made a system swap out of an extra scraped service. **A union is a maximum over a population
   printed as if it were a member.**
2. **Every case carries at least one foreign name** (`w/ foreign == cases` in all nine groups), so the correct
   statement was never "a handful of cases"; it is "**every case carries about three**", with RE1-OB at 3 of its
   ~13.4 services per case against the 11 the topology declares.
3. **And the share is where a real, much larger property sits, on TrainTicket.** **28–33** foreign services per
   case and **31% / 38% / 41% of ALL points** on RE1 / RE2 / RE3 — and those names are the **data tier**
   (`ts-assurance-mongo`, `ts-auth-mongo`, … `ts-voucher-mysql`), 28 of them in RE1 and 33 in RE2/RE3 against a
   topology that declares **42** TrainTicket services. So on the largest system, **about a third of the telemetry
   is on services the call graph does not contain.**

**Reading 3 is not a defect and it is not nothing.** Those are real, non-zero, correctly-parsed rows — which is
why the census's own rule refuses to call a foreign name contamination — but they are telemetry the graph cannot
carry: a fault whose only signature is on `ts-order-mongo` has no node to be attributed to, and an anomaly on a
data-tier service can only reach the ranking through the application services that talk to it. **That is a
quantified bound on what any graph-carrying method can read on TrainTicket**, it applies to every competitor
equally, and it belongs beside the RE1 refutation rather than inside it. It is now the head of the open list.

### 8.4 Acceptance, and one correction to how the change was described

The census is a gate in `cache-datasets.yml` and it ran in **`38013486500`**, which passed and fired
`trigger-benchmark`; the downstream **`38013364469`** then **LANDED, 10 of 10 jobs green**. The nine cells were
read from **that run's own artifacts** and are **byte-identical to the re-baselined golden** — RE1
`80.0 / 92.8 / 68.0` · RE2 `86.7 / 92.2 / 71.1` · RE3 `80.0 / 45.0 / 51.1`.

**Which is worth stating precisely, because the first report of this iteration described it as holding _by
construction_.** It did hold by construction — nothing on the ranking path moved — but a construction argument is
the WEAKER claim, and here it is now the secondary one: the run exists, it is green, and its artifacts reproduce
the baseline exactly. **"It cannot have changed the number" and "the number did not change" are different
sentences, and only the second one is a measurement.** The first is what a report falls back on when it has not
run anything, so it must be labelled as such at the moment it is used, not upgraded afterwards.

### 8.5 The census's `metrics` arm was a CONSTRUCTION — found by asking §8's own question of the LEDGER

**Iteration 103 asked the census that decides STARVED from INERT the same question §8 asks of the corpus, and the
census failed it.** `channelCases(coverage, 'metrics')` returned `coverage.cases`, with the comment _"every
RCAEval case has metrics"_ — and the cases it was handed are `BenchmarkCase[]`, which has carried
`metrics: MetricMap` all along. **A count that is a construction where a measurement is asserted**, on the one
channel every never-ablated prior acts on and the one a competitor's published claim is about.

**The mechanism is why it matters, not the bookkeeping.** `arXiv:2609.27069`'s allegation and this document's
refutation have the **same signature in a count**:

|                | the mechanism                                                                      | what a bare zero says |
| -------------- | ---------------------------------------------------------------------------------- | --------------------- |
| the allegation | a **non-uniform column schema** silently zeroes telemetry for 250 of 375 RE1 cases | nothing               |
| §8's finding   | 735/735 cases carry non-zero telemetry, 0 degenerate                               | nothing               |

A reader given one zero for both cannot tell which was measured, and the fixes are different: one is a converter
defect, the other is a corpus that carries nothing on that channel. **So the census now reports the LEVEL of
every absence, per case**, and the level is a pure function of the count and what the producer recorded:

| level           | the producer's own fact                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------ |
| `READ`          | a non-zero reading was kept — nothing is absent                                                  |
| `FILE-ABSENT`   | the artifact the channel is read from is not in the case directory                               |
| `NO-POINTS`     | the artifact is there and holds no data point                                                    |
| `COLUMN-ABSENT` | points are there and this channel's columns are not among them — **the allegation's mechanism**  |
| `ALL-ZERO`      | points and columns are there and every value is zero — **the degeneracy class §1 and §8 define** |
| `NO-KEPT-ROW`   | non-zero values are there and the retention filter kept none of them                             |
| `UNREPORTED`    | the producer does not say, and the census must not guess                                         |

**`reached > 0` always wins.** The level is a FUNCTION of the count and the evidence rather than a field, so a
recorded reason can never contradict the measurement — a field could be set to `READ` on an empty channel and
nothing would notice, which is why the fence asserts that direction directly.

**And `channelCases('metrics')` is now the count of cases whose telemetry is NOT all zero** — measured from the
cases. §8's number predicts it equals `cases` on our corpus; the census now MEASURES that equality instead of
implying it, and a corpus where it did not hold would print `absent[metrics]: ALL-ZERO on N cases` rather than
reporting full coverage. **The two never-ablated priors act on that channel, so the difference is not cosmetic:
it is the difference between "the metric layer was measured and did not move" and "the metric layer was assumed
and nothing was read".**

### 8.5.1 What the allegation actually says, read from its own section 7 on 2026-10-15

**Verified rather than paraphrased, because the level vocabulary has to name the claim's real mechanism.** The
paper's abstract states the property as _"a non-uniform column schema that silently zeroes telemetry for most RE1
cases"_, and its own §7 supplies what that means: **the raw frame width VARIES BY SYSTEM** — _"Online Boutique
51-60, Sock Shop 421-439, Train Ticket 1180-1446"_ — with the footnote that _"column counts are for one case per
system, since raw frame width varies"_. Its own Table 3 is the demonstration: BARO, RCAEval's reference
implementation, scores **0.880 Avg@5 on Online Boutique** (51 columns, curated RED metrics) against **0.557 on
Sock Shop** (438, raw cAdvisor) and **0.277 on Train Ticket** (1242, raw cAdvisor).

**So the mechanism the allegation names is SCHEMA VARIANCE ACROSS SYSTEMS** — a reader that assumes one system's
columns reads nothing for the other two — and it is therefore `COLUMN-ABSENT` in the vocabulary above, not
`ALL-ZERO` and not `FILE-ABSENT`. **Our converter answers exactly that mechanism and says why**: it detects the
LONG and WIDE shapes **from each file's own columns**, so no case inherits another's schema (§8), and the audit
reads 375 of 375 RE1 cases with non-zero telemetry. **The two claims are about the same level and disagree about
whether it occurs**, which is the one thing a bare zero could not have told a reader.

**And the same section withdraws a claim of its own, which is a fact about competitor completeness rather than
about our numbers.** Its portable artifact reads RE1 only — _"the localization loader in this artifact
(`kintsugi/data/localization.py`) reads RE1 only, and an earlier PSC run labelled RE2 was scored on RE1 folds. **We
withdraw that result and make no PSC claim on RE2** until the model is ported."_ Our record never compared with it
on RE2, so no number moves; what changes is that the reference's own RE2 status is now named rather than left for
a reader of the abstract to infer.

**Two further numbers from the same table, recorded because the row is now more than a single headline**: the
paper's **`Max-deviation` heuristic reaches 0.797 `Avg@5` on RE1** (0.877 on Online Boutique, 0.888 on Sock Shop,
0.627 on Train Ticket), and its `0.915` sits inside a seed spread it reports itself — _"eight independent
stratified seeds span 0.914 to 0.928 (mean 0.921)"_. Both are on `Avg@5`, a metric we do not headline, so **no gap
is read in either direction**; they are recorded because a row that carries one number and not its spread is the
shape this whole document exists to prevent.

### 8.6 The defect the first version of the levels had, and the invariant that found it

The first version assigned each **population** one level: it computed the level from the population's own counts
and then reported `cases.length - covered` at it. **A population can hold cases at several levels at once** — an
all-zero case beside an absent one is two levels and not one — so the version dropped every case its single level
did not describe. The fence's own accounting invariant found it on the first run, in two places:

```
→ expected 2 to be 3                          # `with points` counts points, so an empty map is not one
→ metrics: expected 1 to be 3                  # covered + absent must equal the population, PER CHANNEL
```

The second is the one worth keeping: **a census's counts must partition its population**, and a summary that
assigns one level to a mixed population cannot. The repair moves the level computation inside the per-case loop
and counts cases per (channel, level).

### 8.7 The law

**A COUNT THAT IS A CONSTRUCTION IS NOT A MEASUREMENT.** It is §7's law and the register's law 12 in a new place:
a summary may not return a quantity it did not read, and the tell is that the quantity is exactly the population —
**a number that can never disagree with the thing it describes**. It joins the same family as the artifact whose
header described the defect instead of the corpus (§5.3) and the metric term whose ceiling was a property of its
own rank spacing: in each, the number was produced by the instrument rather than by the world.

**And it is law 3 one level down.** The census's `UNREPORTED` is the MIDDLE absence — the channel is empty and the
reason is not recorded — which is neither _"the file is absent"_ nor _"the values are zero"_. A boolean lookup
would collapse it into one of those two, and the two have different fixes.

### 8.8 The CI run turned the prediction into an OBSERVATION — and printed a fact no local run could

**The ablation battery ran on the revision that changed this census and printed its line for all nine cells**
(`benchmark-rcaeval.yml` run `38728053527`, revision `4acf174`, all twelve jobs green). Section 8 _predicted_ that
the measured metric count equals `cases`; the run confirms it exactly:

| suite | system         | cases | metrics non-zero | logs readable | spans | spanActivity | failedEdges | latency |
| ----- | -------------- | ----: | ---------------: | ------------: | ----: | -----------: | ----------: | ------: |
| RE1   | OnlineBoutique |   125 |      **125/125** |         0/125 | 0/125 |        0/125 |       0/125 |   0/125 |
| RE1   | SockShop       |   125 |      **125/125** |         0/125 | 0/125 |        0/125 |       0/125 |   0/125 |
| RE1   | TrainTicket    |   125 |      **125/125** |         0/125 | 0/125 |        0/125 |       0/125 |   0/125 |
| RE2   | OnlineBoutique |    90 |        **90/90** |         21/90 | 90/90 |         0/90 |        0/90 |    0/90 |
| RE2   | SockShop       |    90 |        **90/90** |         90/90 |  0/90 |         0/90 |        0/90 |    0/90 |
| RE2   | TrainTicket    |    90 |        **90/90** |         40/90 | 90/90 |         0/90 |        0/90 |    0/90 |
| RE3   | OnlineBoutique |    30 |        **30/30** |         30/30 | 30/30 |        30/30 |       15/30 |    0/30 |
| RE3   | SockShop       |    30 |        **30/30** |         30/30 |  0/30 |         0/30 |        0/30 |    0/30 |
| RE3   | TrainTicket    |    30 |        **30/30** |         30/30 | 30/30 |        30/30 |        0/30 |    0/30 |

**735 of 735 cases carry non-zero telemetry, and no cell prints an `absent[metrics]` line at all** — so
`ALL-ZERO` and `COLUMN-ABSENT`, the level the competing allegation names, occur **zero times** on the corpus this
engine reads. The refutation is now an observation carrying a workflow id, taken on the same revision by the
workflow that produced the number.

**And the same run printed the second half, which no local run could: the census names the STARVED channels**, i.e.
terms whose input is absent and on which a 0.0 says nothing about the term:

| cell                        | STARVED terms                                         |
| --------------------------- | ----------------------------------------------------- |
| RE1-OB / SS / TT (125 each) | `logWeight`, `traceWeight`, `topoWeight`, `latWeight` |
| RE2-OB, RE2-TT              | `traceWeight`, `latWeight`                            |
| RE2-SS                      | `traceWeight`, `topoWeight`, `latWeight`              |
| RE3-OB, RE3-TT              | `latWeight`                                           |
| RE3-SS                      | `traceWeight`, `topoWeight`, `latWeight`              |

Three readings follow, and all three are new to this record:

1. **`latWeight` is STARVED on all nine cells** — the latency channel is empty (`0 edges`) everywhere, so the
   latency term has never been measurable in this instrument on any suite. A 0.0 on its row is a statement about
   the corpus, not about the term.
2. **On RE1 — 375 cases, the cell where this project is SECOND and the cell its published 80.27% is computed on —
   ALL FOUR signal terms are starved.** RE1's number is therefore produced by the metric channel and the
   never-ablated priors **alone**: it is a different instrument from the one that produces RE3's cells. This is now
   a stated property of our own published number rather than something a reader had to reconstruct. **Why it is
   starved is settled in §8.9 below, and it is the dataset's own contract.**
3. **`traceWeight` is measured on 60 of 735 cases** (RE3-OB and RE3-TT) — which is consistent with, and explains,
   the largest structural lever this record has: RE3-TT falls 51.1 → 3.6 when `traceWeight = 0`. The term can only
   move a suite that carries span activity, and only two cells do.

**And the census could not say WHY.** Every one of those lines is followed by `absent[...]: UNREPORTED on N/M
cases`, because the four non-metric channels are handed a bare array. **On RE1 that is the difference between a
property of the corpus and a property of our own code**, and the loader's own source shows at least one of the
reasons is deliberate rather than physical: `rcaeval-loader.ts` writes `traces: undefined` beside a comment saying
_"Traces are consumed during topology augmentation (prior to this call) … Set to undefined so GC can reclaim after
augmentation."_ **So reading `undefined` as "the artifact is absent" would be a FALSE statement.** The level
vocabulary may not guess, and `UNREPORTED` is the honest answer **until the party that still holds the evidence
supplies it** — which is a design statement rather than a repair: this census has one field the CALLER already
overrides for exactly that reason (`coverage: { ...summarizeInputCoverage(cases), casesWithSpans }`,
`run-ablation.ts:1254`, because the span count is known to the augmentation and not to the census). **Four channels
need what one already has.**

**New law 40: a census given only what survived cannot report why the rest did not.**

### 8.9 Law 40's question, answered: RE1 is metrics-only by the DATASET's contract, and the level was destroyed one layer above where it is produced

**The CI run left one question open — whether RE1's empty log channel is the corpus or our reader — and it is
answerable from the source, which makes leaving it open a choice rather than a limit.**

`rcaeval-loader.ts` declares the contract in its own header, line 5: _"RCAEval is the primary AIOps benchmark dataset
with 735 cases across 3 suites (**RE1: metrics-only**, RE2: metrics+logs+traces, RE3: full multimodal)"_, and line 11
marks `logs.csv` as _"(RE2/RE3 only; no level column …)"_. **RE1 carries metrics and nothing else, so every channel
it starves is starved because the dataset does not ship it.**

**And the loader already held that fact in a form a program could read.** `loadCase` calls `tryLoadLogs` and
`tryLoadTraces` **unconditionally and defensively** — _"if optional files are missing or malformed, the case is still
loaded with degraded data"_ — so on RE1 both return `undefined` because **the file could not be read**, which is
exactly what the `FILE-ABSENT` level names. **The level is determined at the loader layer.**

**It is destroyed one layer above.** `toBenchmarkCase` writes `traces: undefined` **deliberately** — _"Traces are
consumed during topology augmentation (prior to this call) … Set to undefined so GC can reclaim after augmentation"_
— so by the time the census receives a `BenchmarkCase`, `undefined` means **either** "the file was absent" **or**
"the value was released on purpose", and nothing on that object distinguishes them. **That is law 40 stated as a
mechanism: the evidence of an absence is destroyed by the data path before the census that must report it runs, and
the party that still holds it is `loadCase`, not `toBenchmarkCase`.**

**The consequence is about the standing, and it is the opposite of the direction this document first took.** RE1's
80.27% is a **metrics-only measurement by the dataset's own design** — not our choice, and not a limitation more
reading could lift. **So the reference above us at 85.4% / 82.8% is measured on the same single channel**, and the
5.13 pp is a **METHOD** gap on an identical input rather than an input gap. That is the more urgent reading, and it
removes the most comfortable explanation for the one cell where a named reference leads.

**And a sentence written earlier in §8.8 was corrected in place for exactly that reason.** It read that _"the
reference above us on RE1 reads all three RCAEval environments with tooling"_ — true of the paper in general and
false of RE1, where there is nothing else to read. It is replaced rather than quietly dropped, because the shape it
had — **an inference about a competitor's INPUT drawn from its METHOD** — is the class this document exists to catch.

### 8.10 The census was GIVEN the record — law 40 enrolled, and the level that names the mechanism

**Iteration 103 wrote law 40 from an observation; iteration 104 is the enrolment that obeys it.** The rule reads: _a
census given only what SURVIVED cannot report why the rest did not — the evidence of an absence must be supplied by
whoever still holds it._ What it was written against is a single artifact printing two adjacent lines that
contradict each other (`38728053527`, RE2-OnlineBoutique):

```
input-coverage[OnlineBoutique]: 90 cases | metrics 90/90 non-zero (90 with points) | logs 21/90 readable ...
  latency 0/90 (0 edges)
  absent[latency]: UNREPORTED on 90/90 cases
latency-routes[OnlineBoutique]: 90 cases | ... | rows: shipped 0 | capped 0 | whole-file 1080
```

**The reason was on the line below, in the same artifact, from the same run, computed by a census in the same
process** — and the first census said it did not know it. `latency-channel-views.md` §7 is that reason at length,
and the counts it prints are the record.

**Three changes, and each is a claim.**

| the change                                                                           | the claim it makes                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `summarizeInputCoverage(cases, records)` accepts what each channel's HOLDER recorded | a census may not state a limit its own artifact disproves                                                                                                                                                                                |
| the vocabulary gains `RANKED-VIEW-EMPTY`                                             | a channel that is empty on the ranked view while another view holds rows is a THIRD kind of zero — the input arrived and the derivation the engine was handed discarded it, which establishes nothing about the term in either direction |
| the STARVED line splits into `UNMEASURABLE` and `MEASURABLE-ELSEWHERE`               | those two zeros mean opposite things, and a reader told only _"a 0.0 on it says nothing about the term"_ cannot act on either                                                                                                            |

**`RANKED-VIEW-EMPTY` is ordered above every single-view arm and below `UNREPORTED`**, and both halves are claims.
Above, because it is read off a CROSS-VIEW comparison: when another view holds rows, _"the artifact held no points"_
is not a weaker reading but a **false** one. Below, because it needs a record to exist at all. It is guarded on both
of its fields, so a caller that supplies no views falls through to exactly the arms that were there before it —
which is what makes the change additive rather than a re-reading of every existing level.

**And the record is echoed on the result** (`InputCoverage.records`) so the formatter prints what the census
consulted, rather than being handed a second copy that could describe a corpus the census never saw.

**The holder it asks is the one that already had the answer.** For the latency channel the record is the route
census's own three row counts, passed at `run-ablation.ts`'s assembly site, four lines above the `latencyRoutes`
summarisation that produced them — `{ rowsByView: latencyRowsByView, rankedView: DEFAULT_LATENCY_SOURCE }`, built as
a `Record` total over the owner's `LatencySource` union so a view added there without a count here is a compile
error rather than a view that silently reads zero.

**What it does NOT change, and the fence asserts it directly.** A record explains an ABSENCE; it does not create a
reading. `channelCases(coverage, 'latency')` and `latencyEdges` are unchanged by a record whose ranked view is
empty, and the level is a FUNCTION of the count first — so a covered channel still reads `READ` whatever a record
says about it. No number in §8.8, no row of §7.5's interaction and none of the nine cells moves.

### 8.11 The coverage standard found a MISREPORT, not just an uncovered line

**The gate requires ≥95 % on every dimension, and `directional-evidence.ts` had been 100 / 100 / 100 / 100 at
iteration 103. Iteration 104's change took it to 99.82 / 98.89 with one uncovered line** — the arm of `evidenceFor`
that reads a record carrying `rowsRead` and no views. **Closing it required writing the assertion the arm exists for,
and writing that assertion is what found the defect**: the level that arm would have produced was wrong.

**`ALL-ZERO` is a statement about VALUES**, and it was reached by comparing `nonzero === 0`. For the metric channel
`nonzero` is what its name says. **For every other channel `nonzero` is the count that SURVIVED retention**, and a
row channel has no values to be zero at all — a log line is kept or dropped, a span is a span, a latency edge is
measured on both sides of the injection or it is not. So the first record ever attached to the latency channel or the
log channel would have printed

```
absent[logs]: ALL-ZERO on ...        # "the readings are all zero"
```

when the truth was that the file yielded forty rows and retention kept none. **Same count, different owner,
different fix** — which is the defect the level vocabulary exists to prevent, one level over and inside it.

**The repair is a flag, and where it is set is itself a claim.** `ChannelEvidence.carriesValues` is optional and
`undefined` means `true`, so every evidence literal written before it keeps the meaning it was written with. The
single-arm helper `evidenceFor` sets it to **`false`**, and _not_ to `channel === 'metrics'`: **the metric arm builds
its own evidence from the case's `metrics` map**, so no input reaches the helper with `channel === 'metrics'` — a
comparison no input can make is a branch the coverage gate reports as dead code, and one that reads as if it
protected something (law 6).

**The semantics are pinned BEFORE the wire exists**, which is the point: the log channel's record is the next
iteration's work (`assembleRCAEvalCase` returns `logRowsRead` and the ablation loop drops it), and a wrong level
attached to a real record is worse than no record at all. The fence now asserts four things about a record that
counts rows and names no view:

| the record                                         | the level              | why                                                                               |
| -------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------- |
| `{ logs: { rowsRead: 40 } }`                       | `NO-KEPT-ROW`          | the file yielded rows and the retention kept none                                 |
| `{ logs: {} }`                                     | `NO-POINTS`            | the artifact is there and holds no row at all                                     |
| `{ metrics: { rowsRead: 2 } }` on an all-zero case | `ALL-ZERO`             | the value channel with the SAME shape, so the arm is scoped rather than rewritten |
| any record                                         | the count is unchanged | a record explains an absence; it never creates a reading                          |

### 8.12 The label said "measurable elsewhere" and the next line said `comparable 1`

**Iteration 104's cross-view arm was graded on ROWS, and a real run graded it down.** `benchmark-rcaeval.yml` run
`39029064203` (revision `67dad7b`, all ten jobs green) printed, for `latWeight`:

```
UNFED ON THE RANKED VIEW ⇒ MEASURABLE-ELSEWHERE terms: latWeight — the input exists in another view, so a 0.0
here is NOT the term's verdict and the move is a corpus change
latency-routes[...]: ... comparable 1 | rows: shipped 0 | capped 0 | whole-file 6781
```

**One screen, two lines, opposite claims.** The first says the input exists and the zero is therefore not the term's
verdict. The second says **one case out of ninety** has a cap landing on both sides of the injection anchor — the only
shape a before/after comparison can be read from — while 6 781 latency rows sit in the whole-file view. **Rows are not
usability**, and on this corpus they differ by three orders of magnitude.

**That is the defect §8.10 fixed, reproduced by §8.10's own repair**: a census may not state a claim its own
artifact disproves. It was found by reading the artifact a green run produced, not by reading the code.

**The nine cells, measured** (`whole-file` rows / `comparable` cases, and the level iteration 104 printed):

| cell                                        | whole-file | comparable | printed then           | prints now                                                                                             |
| ------------------------------------------- | ---------: | ---------: | ---------------------- | ------------------------------------------------------------------------------------------------------ |
| RE1-OnlineBoutique / SockShop / TrainTicket |          0 |          0 | `NO-POINTS`            | `NO-POINTS`                                                                                            |
| RE2-OnlineBoutique                          |       1080 |      **0** | `MEASURABLE-ELSEWHERE` | `NO-COMPARABLE-PAIR`                                                                                   |
| RE2-SockShop                                |          0 |          0 | `NO-POINTS`            | `NO-POINTS`                                                                                            |
| RE2-TrainTicket                             |       6781 |      **1** | `MEASURABLE-ELSEWHERE` | `RANKED-VIEW-EMPTY on 90/90 cases (1 usable)` — one case IS usable, so the view really does discard it |
| RE3-OnlineBoutique                          |        356 |      **0** | `MEASURABLE-ELSEWHERE` | `NO-COMPARABLE-PAIR`                                                                                   |
| RE3-SockShop                                |          0 |          0 | `NO-POINTS`            | `NO-POINTS`                                                                                            |
| RE3-TrainTicket                             |       2006 |      **0** | `MEASURABLE-ELSEWHERE` | `NO-COMPARABLE-PAIR`                                                                                   |

**And it corrects a sentence of iteration 103's own acceptance.** That record said `latWeight` "has never been
measurable anywhere in this instrument, on any suite", on the strength of the STARVED list. **RE2-TrainTicket has one
case whose cap lands on both sides**, so the honest statement is **measurable on at most one of this corpus's 735
cases** — not zero, and not "elsewhere" either.

**The repair is a usability count and a level.**

- `ChannelRecord.usable` — cases the holder judged usable, which the route census already computes as
  `casesCapComparable`. Omitted ⇒ **the cross-view arm may not fire at all**, because "rows exist elsewhere" without
  "and some of them can be read" supports neither answer; the level then falls back to `UNREPORTED`, which is the
  truthful statement about a holder that kept rows and never counted usability.
- `NO-COMPARABLE-PAIR` — unanticipated rows exist and none is usable. Placed **above** `RANKED-VIEW-EMPTY` in the
  union, because it is the more specific claim (it needs the same counts _and_ a usability count) and it reports that
  the cross-view comparison came out **negative**.
- The STARVED line gains a **third** bucket, `NO COMPARABLE PAIR ⇒ UNMEASURABLE terms`, because the sentence a reader
  needs is neither "the input never arrived" nor "the view discarded it" but **"the input arrived and this corpus
  cannot compare it"**, which points at the anchor window.
- The level ROW carries the usability count, printed as `(N usable)` when it is fewer than the cases at that level.
  Without it the artifact said `RANKED-VIEW-EMPTY on 90/90 cases` about a population where **one** case was usable —
  the same over-statement one layer up, and the last place the label could still outrun the measurement.

**What it does not change, and the fence asserts it directly.** `channelCases` and `latencyEdges` are untouched by
either level: a record explains an ABSENCE, and the levels disagree about the reason rather than about the count. No
cell of §8.8 moved, no row of §7.5's interaction moved, and the FSE'26 number is untouched.

### 8.13 The last `UNREPORTED` — and it was a granularity error, not a missing measurement

**Every run since §8.10 has printed, on RE2-OnlineBoutique, two facts on adjacent lines that a reader cannot
reconcile:**

```
input-coverage[OnlineBoutique]: 90 cases | ... | logs 21/90 readable (9228 entries) | ...
  absent[logs]: UNREPORTED on 69/90 cases
```

The first line says **21 of 90 cases kept a readable log row**, so the other **69 kept none** — and the second line
says the census does not know why. **It knew**: `assembleRCAEvalCase` measures `logRowsRead` before its retention
filter and returns it in its result, and the ablation loop destructured four fields and never took that one.

**The evidence was not missing. Its granularity was.** A population-level record cannot answer this question,
because the question is _which_ case held rows: `logs: []` reads identically whether the file was empty or every row
was filtered out. §8.10's record is one number per channel per population and that is exactly the wrong shape here,
so the fix is not another field on `ChannelRecord` — it is **the count on the case it describes**.

**`BenchmarkCase.logsReadRows`** now carries it, written by the assembly **inside the branch that has a payload**:

| the case                             | the level     | why                                                                                                                |
| ------------------------------------ | ------------- | ------------------------------------------------------------------------------------------------------------------ |
| `logs: []`, `logsReadRows: 40`       | `NO-KEPT-ROW` | the file held rows and the severity derivation kept none                                                           |
| `logs: []`, `logsReadRows: 0`        | `NO-POINTS`   | the file was read and held nothing                                                                                 |
| `logs: undefined`, no `logsReadRows` | `UNREPORTED`  | the loader produced no payload; **why** is recorded nowhere, and absent-file and failed-parse are different owners |

**That third row is the load-bearing one.** A writer that attached `logsReadRows: 0` to a case with no payload would
convert "the reason is unrecorded" into "the file was read and was empty" — a claim nobody made. The branch is why
the fence asserts the writer's position, not only its presence.

**And the level is per case**, so one population may hold all three at once: the test constructs a two-case corpus
whose log channel reads `NO-KEPT-ROW` on one and `NO-POINTS` on the other, and a three-case corpus that reads one of
each. A population-level level could not have said any of it.

**One refinement of law 40 falls out of this and is worth stating.** The law says the evidence of an absence must be
supplied by whoever still holds it. This iteration adds the missing half: **at the granularity the absence occurs
at**. The assembly held the count and still could not serve the census, because it handed over a per-case fact and
the census reads per-case.

**And one cosmetic defect from §8.12's own output is closed here.** `(N usable)` was printed on every level, so six
of nine cells read `NO-POINTS ... (0 usable)` — inviting a reader to conclude usability had been measured and
failed, when nothing had arrived to measure. The count is now scoped to the two **cross-view** levels, which are the
only ones whose claim is about usability.

---

## 9. How many CLASSES the benchmark has — the ledger's own answer, and the floor under every published number

**Added in iteration 153. Owner of no new script: the instrument is the loss census that every run already writes.**

`arXiv:2609.27069` (2026-09-22) audits RCAEval and reports two properties that "condition any result on it". Its
first is a claim about the _label space_, and it re-prices every accuracy ever printed on this corpus, ours
included:

> RCAEval injects faults into only five services per system while exposing 12 to 70 in telemetry, and the headline
> metric is Avg@5: a ranker reading no telemetry at all places the true culprit in the top five on 99.7 percent of
> held-out incidents, scoring Avg@5 0.488. That prior, not the uniform-random 0.137, is the honest
> in-distribution floor, and it collapses to 0.192 across systems.

**This repository's own artifact confirms it, and the confirmation is exact rather than approximate.** The loss
census records one row per case with its ground truth, so the label space is readable from the 735 rows of run
`40803879406` at `24dc3bc` — no new instrument, no new dispatch:

| cell               |   n | distinct truths | the label distribution | majority-class Top-1 floor |       ours |    gap | candidates exposed (median) |
| ------------------ | --: | --------------: | ---------------------- | -------------------------: | ---------: | -----: | --------------------------: |
| RE1:OnlineBoutique | 125 |           **5** | 25 / 25 / 25 / 25 / 25 |                      20.0% |      85.6% |  +65.6 |                          10 |
| RE1:SockShop       | 125 |           **5** | 25 / 25 / 25 / 25 / 25 |                      20.0% |      92.8% |  +72.8 |                          14 |
| RE1:TrainTicket    | 125 |           **5** | 25 / 25 / 25 / 25 / 25 |                      20.0% |      83.2% |  +63.2 |                          64 |
| RE2:OnlineBoutique |  90 |           **5** | 18 / 18 / 18 / 18 / 18 |                      20.0% |      88.9% |  +68.9 |                           9 |
| RE2:SockShop       |  90 |           **5** | 18 / 18 / 18 / 18 / 18 |                      20.0% |      94.4% |  +74.4 |                          13 |
| RE2:TrainTicket    |  90 |           **5** | 18 / 18 / 18 / 18 / 18 |                      20.0% |      83.3% |  +63.3 |                          68 |
| RE3:OnlineBoutique |  30 |               4 | 15 / 9 / 3 / 3         |                  **50.0%** |      83.3% |  +33.3 |                           9 |
| RE3:SockShop       |  30 |               3 | 12 / 9 / 9             |                  **40.0%** |      60.0% |  +20.0 |                          13 |
| RE3:TrainTicket    |  30 |               2 | 15 / 15                |                  **50.0%** |      70.0% |  +20.0 |                          68 |
| **735**            | 735 |               — | per-cell priors        |                 **23.27%** | **85.85%** | +62.58 |                           — |

Three findings, and the first two are not the paper's:

1. **RE1 and RE2 are five-way and perfectly BALANCED.** Every one of those six cells has exactly 5 truths at
   exactly equal frequency (25 each on RE1, 18 each on RE2). So on 645 of the 735 cases — 87.8% of the corpus — a
   prior buys **nothing** over chance: the majority floor and the uniform floor are the same 20%. This is the
   strongest validity statement this corpus can make in our favour, and it is a property of the _dataset_, not of
   our ranking: on those cells the task is genuinely 5-way, and 20% is the price of not reading the telemetry.
2. **RE3 is neither balanced nor five-way, and that is where the honest floor is high.** TrainTicket exposes two
   truths at 15 each, SockShop three at 12/9/9, OnlineBoutique four at 15/9/3/3. A constant answer therefore
   scores **50.0 / 40.0 / 50.0%** on the three cells that carry our weakest numbers — so `RE3:SockShop 60.0%` is
   +20.0 over a prior, not +60, and `RE3:TrainTicket 70.0%` is +20.0. **Those two cells cannot carry a SOTA claim
   on their own**, and any competitor number on them inherits the same floor.
3. **`Avg@5` is degenerate on this corpus, and this is arithmetic rather than opinion.** Every cell has at most 5
   distinct truths, so a _constant_ top-5 naming the cell's five truths scores Avg@5 **100.0% on all 735 cases**.
   The paper's 99.7 / 0.488 is the version of that number a ranker who does not know the label set can reach; with
   the label set known it is 1.000. A metric with a 1.000 ceiling reachable without reading any telemetry cannot
   rank two methods, which is why this repository reports **Top-1**, whose per-cell floors are the column above.

**The cross-system collapse the paper reports is also visible in our label sets**, and the mechanism is the one it
names: the three systems' truth sets are disjoint (OnlineBoutique's five, SockShop's five, TrainTicket's five share
no service name), so a prior fitted on one system scores 0 on another — `0.192` against `0.488`. Our own artifacts
say the same thing from the other side: the trace term's fifteen hits on RE3-TrainTicket are _all_
`ts-auth-service`, i.e. one of that cell's two truths, and its five misses are all the other one. A term that
recovers the prior within a cell, and nothing across cells, is exactly what a prior-driven benchmark rewards.

**Correction, iteration 225 — the `ours` column above is the `641`-era reading, and the floor is now a READING
rather than a section.** The label columns of the table are dataset facts and stand unchanged; the accuracy column
belongs to the run it was read from and has moved with the engine: `RE1` `89.6 / 95.2 / 89.6`, `RE2`
`93.3 / 97.8 / 83.3`, `RE3` `83.3 / 63.3 / 73.3`, `656 / 735 = 89.25 %`. `benchmarks/src/prior-floor.ts` now
computes both baselines — uniform and majority-class, which coincide on the six balanced cells and separate on the
three `RE3` cells — from each cell's own truth support, and every run prints them beside its rate with the share
of the reachable margin the engine occupies. `docs/prior-floor.md` owns that record. The per-class split it adds
is the sharper form of finding 2 above: on `RE3:SockShop` this engine is `9 / 9` on `front-end`, `5 / 12` on
`carts` and `5 / 9` on `orders`, so **on the majority class it is seven cases behind a constant answer**, and its
whole lead on that cell comes from the one class a prior cannot name.

### 9.1 What this does not license

- **It does not lower any published number.** 85.85% Top-1 on 735 cases stands, and the floors above are beside it
  rather than subtracted from it. A 5-way problem still has to be solved by reading telemetry, and 20% is what
  comes for free.
- **It does not say RE3 is small.** It says RE3 is _prior-heavy_: 90 cases over 2–4 truths with an imbalanced
  distribution. That is a property to report, not an excuse — and it is why the RE3 row of every comparison table
  in this repository should carry its floor in the same line from now on.
- **It says nothing against `Avg@5` as a metric in general.** It says `Avg@5` on a corpus whose label set has five
  members cannot separate methods, which is a property of this corpus's label cardinality.
- **The floors are conventions, not measurements of a method.** "Majority class" is the strongest constant
  predictor on a Top-1 metric; a competitor's `Avg@5 0.488` is the strongest constant top-5 a _blind_ predictor
  reaches. Both are computed from the ledger, and the ledger is a dataset fact.

## 10. The corpus we do not run — `RCAtlas`, 90 validated cases over eight public datasets

**Found 2026-10-30, not adopted.** `arXiv:2610.35767` (_Free to Look, Free to Reason_) evaluates on **RCAtlas**:
**90 validated cases drawn from eight public datasets**, six models, three reasoning efforts. Its own baseline
table is the reason it is worth a line here: on that population, **non-LLM statistical and causal methods read
PR@1 6–39 %**, published LLM agents **16–53 %**, and three "simple harnesses" that prescribe none of the
model's calls **65–77 %**.

Two facts, kept apart:

1. **A floor is published for the class this engine belongs to.** 6–39 % for statistical and causal methods is
   a number our cohort would be filed under, and it is far below the 86.94 % this engine reads on RCAEval —
   which is exactly why the two cannot be compared: they are different populations, and the paper's own point
   is that per-paper evaluations on per-paper data do not compose.
2. **The population is 90 cases over eight datasets.** That is 11 cases per dataset before any fault-type
   split, which cannot support a per-cell claim — the same objection §9 raises against a 30-case RE3 cell —
   and no per-case result file was read, so the label set, the injection protocol and the candidate
   construction are all unverified.

**Not adopted, and named rather than implied.** Running this engine on RCAtlas would need the dataset's own
labels, which this record has not established; and a 90-case fold cannot enter the standing table beside the
735 without a caveat that would dominate its own number. What would make it worth the acquisition work is a
per-case result file from any reference on it, because that is the artifact that turns "different populations"
into a measurable gap.

### 10.1 The availability check — 2026-11-05, and it answers the question the paragraph above left open

The paragraph above said the labels were "not established". They are not established because **the release is not
the dataset**: the authors' distribution link (`ufile.io/5ww9iyfb`, discovered 2026-11-05) serves a single
**51.3 KB** `rcatlas_release.tar.gz`, created 2026-10-26 and **expiring 2026-11-15** — one link, twenty days. A
per-case telemetry footprint of "3.7万 to 560万 rows" across 90 cases cannot fit in 51 KB, so what is published is
the manifest, the labels and the harness, and the telemetry must be re-assembled from the eight upstream public
datasets the core set was drawn from.

Three consequences, and the first is why the §10 verdict does not change:

1. **The corpus is not reproducible from a stable artifact.** An expiring file-sharing link is not a dataset
   release, and a manifest without a pinned upstream revision per case is not a re-runnable benchmark. Adopting it
   would mean depending on a link that has already been counted down by nine days.
2. **No per-case result file was published either**, so the second condition §10 sets — a per-case artifact from a
   reference — is also unmet, and the `PR@1 65–77 %` band cannot be put on the same axis as this project's numbers.
3. **The class floor is the useful part and it is already recorded**, in §10 finding 1. The 90-case population
   cannot carry a standing-table row at 11 cases per dataset.

Recorded rather than pursued, and re-checkable: the link, its size and its expiry date are the whole of the
evidence, and a later release that ships per-case telemetry with pinned upstream revisions would reopen §10 on its
merits.

**Update 2027-01-01 (iteration 580).** The link now reads `File expired on: 11/25/2026, 7:18:52 PM` (size
51.3 KB); GitHub repository search (`RCAtlas`, `rcatlas-core`, `core90_cases`, `rcatlas_release`) returns 0 on
every query, Hugging Face dataset search `rcatlas` returns 0, and arXiv `2610.35767` still has one version
(2026-10-26) pointing at the same link. With the case list inside the expired package, neither the 90 cases nor
the 27 RCAEval-sourced ones can be selected: the corpus is recorded **expired / unresolvable** and no RCAtlas
number is reported (`docs/rcatlas-crosswalk.md` §7).

## 11. Two more corpora found on 2026-10-30, and the one metric this record should publish next

**`ORCA-bench` (Cornell, `arXiv` preprint 2026-07-31).** 1 079 RCA tasks over the OpenTelemetry Astronomy Shop
demo, six days of continuous operation, more than 50 GB of telemetry across traces, metrics and logs, every
task generated by a feature-flag switch and hand-verified by an on-call SRE. It is the first corpus on this
list built to reproduce the *shape* of a real incident response — an ambiguous user report, a telemetry query,
and a root cause at the source-line level — rather than an injected fault with a service label.

**Not adopted, on the two grounds §10 already established.** The tasks carry a different candidate
construction (source-line, not service), so the label set is not the same object this engine ranks; and no
per-case result file from any reference was read, so there is nothing to compare against. The census in §8
exists to keep that distinction visible: a corpus that is large is not a corpus that is comparable.

**`Blast Radius Bench` (Edge Delta, v1).** Six scenarios on a microservices demo plus reconstructions of
production incidents, graded on recovering the **directed causal edges** rather than a single node, with an
explicit **reversed-causality count** — "how many edges the model inverted, claiming a downstream victim
caused an upstream service" — described by its authors as the single most diagnostic error in incident
reasoning.

**This one is not a corpus to adopt; it is a metric this record does not publish and should.** The failure it
counts is exactly the one this engine's own readback found and could not name in a number: on the enrolled
configuration the rank-2 band of the 94 remaining misses contains six cases where `ts-admin-travel-service`
outranks the truth, three where `front-end` does, and twenty-two where the truth's own CALLEE does — a
direction error in two of the three groups (docs/topo-share.md §11). Every artifact in `docs/` reports the
truth's rank; none reports **how often the winner is downstream of the truth**. That is a column the census
could carry from data it already has, and it is the first thing the next axis should be measured with.

## 12. The twelve cases a local corpus was missing, and how they were found

**The observation.** The battery reports `Cases discovered: 735` on every cell, and the standing anchor's denominators
are `125 / 90 / 30`. A development corpus assembled by hand reported **723**: `125 / 120 / 123` for RE1, `87 / 90 / 90`
for RE2 and `28 / 30 / 30` for RE3. Twelve cases — and no run in this record had ever compared the two numbers,
because the local corpus and the battery's corpus are different objects and nothing joined them.

**The forensics, from the battery's own per-case census.** `rcaeval-loss-census-{re1,re2,re3}.jsonl` carries one
record per case, so the case-ID sets can be differenced against a directory listing. Two distinct defects came out of
that diff, and they are worth separating because they fail differently:

| defect                         | count | what it looked like                                                                                                                              | why it is silent                                                                                                       |
| ------------------------------ | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| directories absent from the copy | **7** | five RE1:SockShop cases and two RE1:TrainTicket cases were simply not there                                                                      | discovery walks what exists; a missing case is not an error                                                             |
| directories present but EMPTY    | **5** | `re2ob_currencyservice_delay_3`, `re2ob_productcatalogservice_mem_2`, `re2ob_recommendationservice_disk_3`, `re3ob_emailservice_f1_3`, `re3ob_emailservice_f5_3` — `os.listdir` returns `[]` | a directory with no `metrics.json` is filtered by the same rule that filters a directory that is not a case at all |

**Why it mattered enough to fix before measuring again.** A twelve-case difference is larger than most arms in this
record: the log-fidelity repair that added `RE3:OnlineBoutique 25 → 26` is **one** case, and the four-state ablation
that justified it is quoted in case-level percentages whose denominator is 30. A cell read as `26/28` and a cell read
as `26/30` are not the same number wearing different denominators — they are two different measurements, and the
local one was taken on a corpus the published anchor does not describe.

**The repair, and the parity check that licenses it.** The twelve cases are restored from the dataset the battery
itself converts (`phamquiluan/RCAEval`), through the repository's own bridge, so the JSON/CSV the engine reads is
produced by the same code path as the battery's:

1. list each case directory from the dataset's tree endpoint and fetch its files into a staging tree, one directory
   per case;
2. convert with the repository's own bridge, pointed at the staging tree
   (`scripts/convert-parquet-to-json.py --data-dir <staging> --out-dir <converted>`);
3. install into the corpus and confirm the count the runner prints.

**The parity check is the part that makes this a repair rather than a guess.** A control case the corpus already
carried was re-downloaded and re-converted, and all four of its artifacts came out **byte-identical** to the copies in
place: `metrics.json` (7,734,988 bytes), `logs.csv` (10,955,610), `traces.csv` (70,884,983) and `inject_time.txt`. A
reader version that wrote different CSV would have produced a corpus of two vintages stitched together, and the stitch
would have been invisible in every number.

**What a fence for this would have to be, and why there is not one here yet.** The honest fence is not "735 cases
exist" — that is a property of a dataset this repository does not own, and hard-coding it in the runner would fail on
the day the benchmark adds a case. It is a comparison of the run's own `Cases discovered:` line against the
denominators of the standing anchor, printed as a one-line verdict at the start of every run and refused only under an
explicit flag. Until that exists, the reading rule is the one this section states: **a local number is comparable to
the standing anchor only when its own `Cases discovered:` line carries the anchor's denominators — and every run
prints that line.**
