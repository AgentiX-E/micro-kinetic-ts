# The switch-arm admission envelope on FSE'26

Iteration 564. Pre-registered in `docs-repository:PREREGISTRATION_564.md` before the module was
written. No engine change, no `src/` change, digest `95dee7f767b7`; cost **¥0.00** (offline over the
recorded dumps, no model call, no embedding call, no network access).

## 1. The question

The deterministic term and monotone-order axes are closed on the 1 422-case FSE'26 panel (register
§508–§520). The remaining lever in the record is an LLM/agent switch arm: the engine decides, a
provider-agnostic proposer may name at most one recorded candidate, and an abstain-first verifier
admits or refuses it; a refusal settles on the engine's `ranked[0]`.

Before spending a token, this iteration prices that arm offline. For any admission gate that opens
on a set of cases, let

- **ceiling** = opened misses (cases whose head is not accepted): a perfect proposer repairs them;
- **exposure** = opened hits (cases whose head is accepted): a wrong override breaks them.

If every opened case is overridden and the override is right with probability `p`, the expected net
Top@1 is `p × opened − hits`. The **break-even precision** is therefore `hits / opened` — the
engine's own accuracy on exactly the population the gate opens. Any arm on that gate must be right
more often than the engine already is there, or it loses.

## 2. Data and join

The same two recorded artifacts 554–563 read: the terms dump (`datapack`, `faultType`, `accepted[]`,
`candidates[{id, score, terms}]` in published order) and the per-case artifact (`datapack`,
`faultType`, `accepted[]`, `ranked[]`, `truthRank`). The join refuses a missing record, a duplicate
terms datapack, a terms record without a per-case, `candidates[0].id ≠ ranked[0]`, or fewer than two
candidates. On the panel: **1 422 cases, 22 misses, 1 400 hits**, candidate arrays of 49 (1 412) or
50 (10) entries.

`margin = score(candidates[0]) − score(candidates[1])` in the published order; `spread =
score(candidates[0]) − min(score over the case's candidate array)`. A miss is `ranked[0] ∉ accepted`.

## 3. The 16 pre-registered gates

Thresholds `t ∈ {0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5}` in both band families.

| gate | opens when |
|---|---|
| `all` | every case |
| `margin-band:{t}` | `margin ≥ 0` and `margin < t` |
| `relative-band:{t}` | `spread > 0` and `margin ≥ 0` and `margin / spread < t` |
| `reversed` | `margin < 0` (the published order is not score-sorted) |

## 4. The envelope reading

| gate | opened | misses (ceiling) | hits (exposure) | break-even precision | max net | reachable at 0.90 |
|---|---:|---:|---:|---:|---:|---|
| `all` | 1 422 | 22 | 1 400 | 0.984529 | 22 | no |
| `margin-band:0.01` | 3 | 0 | 3 | 1.000000 | 0 | no |
| `margin-band:0.02` | 7 | 0 | 7 | 1.000000 | 0 | no |
| `margin-band:0.05` | 21 | 2 | 19 | 0.904762 | 2 | no |
| `margin-band:0.1` | 41 | 4 | 37 | **0.902439** | 4 | no |
| `margin-band:0.2` | 74 | 5 | 69 | 0.932432 | 5 | no |
| `margin-band:0.3` | 107 | 5 | 102 | 0.953271 | 5 | no |
| `margin-band:0.5` | 218 | 8 | 210 | 0.963303 | 8 | no |
| `relative-band:0.01` | 9 | 0 | 9 | 1.000000 | 0 | no |
| `relative-band:0.02` | 21 | 2 | 19 | 0.904762 | 2 | no |
| `relative-band:0.05` | 49 | 4 | 45 | 0.918367 | 4 | no |
| `relative-band:0.1` | 87 | 6 | 81 | 0.931034 | 6 | no |
| `relative-band:0.2` | 230 | 6 | 224 | 0.973913 | 6 | no |
| `relative-band:0.3` | 399 | 11 | 388 | 0.972431 | 11 | no |
| `relative-band:0.5` | 804 | 18 | 786 | 0.977612 | 18 | no |
| `reversed` | 46 | 4 | 42 | 0.913043 | 4 | no |

Reference line: 0.90, the best published LLM-agent end-to-end accuracy on RCABench (ThinkDepth.ai +
Sonnet, 90.0 Acc@1). It is a different panel and a different task, so it is a reference, not a
bound; a selective arm can in principle exceed its overall accuracy. A gate is *reachable at the
reference* when it can repair at least one miss and `break-even ≤ 0.90`.

**Reading.** No gate is reachable at the 0.90 reference line. The minimum break-even precision over
positive-ceiling gates is **0.902439 at `margin-band:0.1`**: the tightest band that reaches any miss
opens 41 cases on which the engine is already right 37 times. The 22 misses are not concentrated in
the engine's low-margin zone — only 2 have `margin < 0.05`, 4 have `margin < 0.1`, and 4 are
reversed — so an uncertainty gate opens mostly on cases the engine still gets right. The gate that
reaches the most misses (`relative-band:0.5`, 18 of 22) opens 804 cases on which the engine is right
**97.76 %** of the time, so an override there must beat 97.76 % to pay for itself.

## 5. The precision frontier

Expected net Top@1 of overriding every opened case at a claimed override precision `p`
(`p × opened − hits`), best gate in grid order on a tie:

| claimed precision `p` | best gate | expected net Top@1 |
|---:|---|---:|
| 0.90 | `margin-band:0.05` | −0.10 |
| 0.92 | `margin-band:0.1` | +0.72 |
| 0.95 | `margin-band:0.1` | +1.95 |
| 0.97 | `relative-band:0.1` | +3.39 |
| 0.99 | `relative-band:0.5` | +9.96 |

At the published frontier's overall accuracy (90.0 %) the best gate is still slightly negative. A
content verifier that lifts admitted-proposal precision above the gate's bar is the only route
from here; the frontier quantifies how much precision buys how much net Top@1.

## 6. The proposal replay surface (for 565)

`replayProposals(cases, gate, proposals: Map<datapack, candidateId>)` is the readback a hosted arm
feeds: a proposal key that is not a recorded datapack is an error; per proposed case it counts
`noop` (id equals the head), `refusedUnlisted` (not a recorded candidate), `refusedGate` (gate
closed), `repair` (id accepted) and `break` (otherwise), and reports `net = repairs − breaks`,
`admitted = repairs + breaks` and `precision = repairs / admitted` (`null` when nothing was
admitted). No proposal map is run in 564; the surface exists so 565 can read a hosted arm on the
same arithmetic.

## 7. What this does and does not claim

- It is arithmetic over the recorded candidate scores and accepted lists. It does not test a model,
  does not estimate a model's accuracy, and changes no engine number.
- The 0.90 line is a reference, not a bound. The primary results are the per-gate break-even bars
  and the frontier.
- **565 kill criterion** (pre-registered): a hosted switch arm on the same panel must, for the gate
  it uses, report `net > 0` and `precision on admitted > that gate's break-even`; otherwise the gate
  family is refused and closed. Any regression against `1 400 / 1 422` is reverted/rejected.

## 8. Reproduction and pilot disclosure

- `pnpm exec tsx benchmarks/src/run-switch-arm-envelope.ts --terms <terms.ndjson> --per-case <per-case.ndjson> [--out <json>]`
  (1.1 s wall on this machine; exit 0).
- Module coverage 100 % statements / 100 % branches / 100 % functions / 100 % lines (28 tests, v8,
  no mocks); `pnpm verify` green; scoring-contract digest byte-identical.
- Pilot reads before the pre-registration are listed in `docs-repository:PREREGISTRATION_564.md`
  §6; the module reproduces every one of them exactly (minimum break-even 0.902439 at
  `margin-band:0.1`; zero reachable gates at 0.90; frontier −0.10 / +0.72 / +1.95 / +3.39 / +9.96).
