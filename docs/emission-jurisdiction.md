# The emission term's jurisdiction: a protective margin for the absence

**Status:** instrument shipped, ENROLLED at `w = 0.5`; the unmeasured side carries a protective margin of
`EMISSION_JURISDICTION_MARGIN_FRACTION = 0.25` of the term's largest measured award. **Code:**
`src/tree/pruning/emission-jurisdiction.ts`, wired in `src/tree/pruning/pruner.ts`; test:
`src/tree/__tests__/unit/emission-jurisdiction.test.ts`. **Measured on:** the strict semantic nine cells
(`docs/sota-comparison.md` §0p-xv), 735 cases: **697/735 = 94.83 %**, +2 cases over the retired hard stratum
and +2 over the ungated arm, with no cell down and `Top@3` / `Top@5` unchanged (`715` / `728`). *(Iteration 538
moved the shipped default to `poolAdmission = log-evidence` — the strict nine cells read **698/735 = 94.97 %**
(`docs/sota-comparison.md` §0p-xvi) — and iteration 539 added the `restart` term and extended the clause to it,
and iteration 540 read the restart term's pre-window as a distance (no knob moved); the strict nine cells now
read **709/735 = 96.46 %** (`docs/sota-comparison.md` §0p-xviii). The gamma table below
was measured before those enrolments and has not been re-read under the new default.)*

`docs/emission-intensity.md` closed this term at weight `0` on an argument that looked like a theorem: on every
case the arm lost, the truth does not emit, and "telling a source from a caller emitting on a dead dependency's
behalf is a DIRECTION question, and this corpus does not carry the direction channel it needs". The direction
half of that sentence is true and stays true. The step from it to "the term cannot ship" was wrong, and this
document is the measurement that separates the two claims.

## 1. The defect was representational

`computeEmissionScores` is SPARSE, and its own docblock says what a missing entry means: no `error` channel, no
aligned denominator, a window with zero traffic, or a rate that did not rise. Absence is the instrument's word
for *this case cannot answer for this node*.

The term is additive. A lookup that misses returns the neutral `0`:

```
finalScore(v) += emissionWeight × (emissionScores.get(v) ?? 0)
```

and a share of `0` loses to every node the term could measure. So a node the instrument never measured was
ranked as if it had been measured at zero — which is the one inference this repository refuses everywhere else.
It refuses it for spans (`docs/span-name-join.md`: a rejected span is absent, and its traffic is dropped with
it), for channels (`metricDrop` files a refusal under a REASON rather than a zero), and for the term's own
empty case (a case below the floor yields an EMPTY map, "an absence and not a measured zero").

Seven cases paid for that inconsistency at iteration 254. In every one of them the node the arm overturned had
**no emission reading at all** (`docs/closed-axes-register.md` iteration 254 carries the table): two are silence (a
`loss` fault leaves the source with zero emissions), five are a MISSING CHANNEL. Both are absences of the same
kind, and neither is a statement that the node emitted nothing while others emitted more.

**Iteration 254's repair, and why it is retired.** The first rule was a hard stratum: rank the base order
without the term, keep the MEASURED candidates in the positions that order gave them, and let the term decide
only inside that stratum. It shipped at `666/735` on the battery of its day and protected every unmeasured
leader. Its bill is that it also refuses cases where the measured emitter is the truth: the stratum cannot let
a measured candidate move past ANY unmeasured one, so on `re3ss_orders_f4_2` and `re3ss_orders_f4_3` it pinned
the unmeasured `user` above the truth `orders` (truth ranks 3 and 2 where the plain score order already puts it
first). A hard stratum is a veto with no dose; iteration 536 replaces it with a margin.

## 2. The rule

> Every unmeasured candidate carries a protective margin equal to **a quarter of the term's largest measured
> award on that case**; the order is by score with that margin added to the unmeasured side. A measured lead
> smaller than the margin cannot overturn an unmeasured leader; a lead larger than it can.

```
C      = max over measured rows of (score − baseScore)      // the term's largest contribution
M      = EMISSION_JURISDICTION_MARGIN_FRACTION × C          // 0.25
key(v) = score(v) + (measured(v) ? 0 : M)
sort   = key descending, serviceId ascending
```

`orderWithEmissionJurisdiction` implements exactly that. It degenerates correctly at every edge: an empty map
or an all-measured case has `M = 0`, every measured contribution of zero has `M = 0`, and all three are the
ordinary sort — with `emissionScores` undefined (the term switched off) the pruner never calls it at all.

Three properties are why the constant is a FRACTION rather than a score delta:

- **Scale is the term's own.** `C` is read off the same product `weight × share` the ledger already prints, so
  the margin is `0.25 w` at most and shrinks with `emissionWeight` in exactly the proportion the term's own
  contributions do. A fixed constant would import a unit the score vector does not promise.
- **Dimensionless and candidate-count free.** Capping `C` by the largest measured award (rather than spreading
  it over the base scores or dividing by the candidate count) makes the margin a property of the term alone;
  a case with two measured nodes and a case with forty get the same rule.
- **It is a dose, not a veto.** An unmeasured leader whose lead over the best measured candidate is real stays
  head; one whose lead is inside the noise the term itself is worth yields to a measured candidate that clears
  it. That is the one behaviour the hard stratum could not express.

## 3. The measurement: three arms, one tree, nine cells

The strict semantic battery (735 cases), read from per-case terms by replay and confirmed by a push battery:

| arm | RE1:OB | RE1:SS | RE1:TT | RE2:OB | RE2:SS | RE2:TT | RE3:OB | RE3:SS | RE3:TT | Top@1 | Top@3 | Top@5 |
| --- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| `w = 0.5`, no jurisdiction | 116 | 122 | 123 | 84 | 88 | 83 | 26 | 28 | 25 | 695 | 715 | 728 |
| `w = 0.5`, hard stratum (retired) | 116 | 122 | 123 | 84 | 89 | 83 | 26 | 26 | 26 | 695 | 715 | 728 |
| `w = 0.5`, protective margin (shipped) | 116 | 122 | 123 | 84 | 89 | 83 | 26 | **28** | 26 | **697** | 715 | 728 |

The margin **dominates both arms it replaces**:

- Against the hard stratum: `+2` (`re3ss_orders_f4_2` truth rank `3 → 1`, `re3ss_orders_f4_3` `2 → 1`),
  **0 lost**, three suites and nine cells otherwise byte-identical. It also changes the ORDER of 30 further
  cases below the head without changing any rank these columns count.
- Against the ungated arm: it keeps both gains the ungated arm had (`orders_f4_2`, `orders_f4_3`) and repairs
  both of its losses (`re2ss_payment_loss_1` `2 → 1`, `re3tt_ts-route-service_f1_2` `2 → 1`), so the margin is
  the only one of the three arms with 697.

`85.7 % → 92.9 %` on `RE3:SockShop` per-type `AC@1` (`f4`: `42.9 → 71.4`), `Avg@5` `95.7 → 97.9`; the nine-cell
mean `AC@1` `92.8 → 93.6`. `RE1` and `RE2` are untouched cell for cell.

**Why 0.25, and not a fitted value.** The gamma scan is flat across an order of magnitude: `0` → 695,
`0.03–0.045` → 696, **`0.05–0.45` → 697**, `0.50` → 696, `0.6` → 696, `0.8` → 694, `1.0` → 691. `0.25` is the
midpoint of the plateau, chosen before the push battery read back, not an endpoint. Two other normalizations
were priced and rejected even though they also read 697: a fraction of the base-score spread (couples the
margin to the dispersion of terms that have nothing to do with emission) and fixed point shares of the score
range (imports a unit). `max-emission-stake` is the only one whose scale is the term's own.

## 4. Sensitivity: the margin is not a knife edge

| gamma | 0 | 0.03 | 0.05–0.45 | 0.50 | 0.6 | 0.8 | 1.0 |
| --- | --: | --: | --: | --: | --: | --: | --: |
| Top@1 | 695 | 696 | **697** | 696 | 696 | 694 | 691 |

The plateau is `0.05–0.45` wide and the shipped value sits in its middle; the margin scales linearly with
`emissionWeight`, so the rule's form is unchanged at every weight and the `w = 0` ablation never builds the
map. No grid search was run for the point estimate: the plateau was observed on the replay, the midpoint was
written into the pre-registration, and the engine battery then read it back.

## 5. What this does NOT fix

- **`RE3:TrainTicket`'s three error-value cases are untouched** (`26/30` before and after). They are not
  emission failures at all: the truth emits nothing and ranks first, and the term never had a case against it.
- **The direction question is still open.** Telling a caller emitting on a dead dependency's behalf from a
  silent source needs an edge-level channel this corpus does not export (`0` failed-edge latency records over
  125 cases) and FSE'26 does; neither a magnitude nor an onset rule carries direction
  (`docs/closed-axes-register.md` iteration 254). The intake hypothesis was measured and refuted there and is not
  re-derived here.
- **FSE'26 is inert under this rule, by measurement rather than by hope.** The complete 1 422-case term dump
  carries `emission` as `[null, null]` on every candidate (0 measured entries), so `M = 0` on every case and a
  full replay changes 0 of 1 422 orders; the local full run stays `1 400 / 1 409 / 1 416`. Cloud-OpsBench is
  likewise inert: 0 measured emission candidates across its 156 cases, and a replay of all six arms moves 0
  cases. The 536 change is a *strict-battery* gain and moves no other standing panel.

## 6. Reproduce

```bash
# the rule, on the two orders (no engine)
npx vitest run src/tree/__tests__/unit/emission-jurisdiction.test.ts

# the nine cells under a battery (the corpus is 38 GB of per-case JSON)
npx tsx benchmarks/src/run-rcaeval.ts --suite re3 --system ss --data-dir <corpus>

# the terms replay: 735 strict terms through the margin pipeline
python3 /root/rcabench/an535/margin_replay535.py
```

`docs/closed-axes-register.md` §477 records the enrolment, the retired hard stratum, and the 536 anchor roll.
