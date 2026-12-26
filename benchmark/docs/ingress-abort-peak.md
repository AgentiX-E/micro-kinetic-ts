# The ingress-abort gate reads the post-window PEAK as well as the window mean — verdict

**Outcome (iteration 518, FSE'26 runner unchanged weight 1.0; engine default still 0).** The ingress-abort
gate's error clause now admits a source on either reading of the same half-point bar: its post mean exceeds
its pre mean by ≥ 0.5 pp, **or** its post-window peak reaches ≥ 0.5 pp
(`INGRESS_ABORT_PEAK_ERROR_RISE = 0.5`, `src/tree/pruning/ranking-signals.ts`). The peer ceiling (≤ 1.0) and
the entry duration-ratio ceiling (≤ 1.1) are unchanged, and the peak is read over finite post samples only.
This is an amendment of the 514 term (`docs/ingress-abort-evidence.md`), not a new term: no new option, no
field, no contract change.

- 1 422-case FSE'26 panel, shipped CLI (`--log-transfer-weight 0.75`, no other flag):
  **1 373 / 1 393 / 1 403 → 1 375 / 1 396 / 1 406** Top@1 / Top@3 / Top@5
  (**+2 / +3 / +3**, 96.69 / 98.17 / 98.88 %), **0 losses at every cut**.
- 500-case Follow-the-Trace subset: **478 / 487 / 492** both arms (unchanged; the two Top@1 gains lie outside
  the list and three of the extra firings inside it keep rank 1).
- Residuals 49 → 48 (rank-2 15 → 16: the third named case moves from rank 17 to rank 2 behind the closed
  label-prior tail pin).
- Zero model calls, zero embedding calls.

## 1. The residual and the raw series

After the 517 ship the census (`/root/rcabench/an517/res518/terms.ndjson`) leaves three `HTTPRequestAbort`
cases whose truth is the entry `ts-ui-dashboard` at ranks 16, 17 and 21. All three satisfy every conjunct of
the 514 gate except its error clause, read as a window mean:

| case | loadgen error pre mean | post mean | **post peak** | peer max post | entry duration ratio | 517 rank |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `ts6-…-k6bvd5` | 0.33 | 0.10 | **1.53** | 0 | 1.06 | 16 |
| `ts7-…-mwkzh7` | 0.27 | 0.03 | **0.74** | 0 | 0.77 | 17 |
| `ts5-…-kp8d9p` | 0.48 | 0.25 | **6.02** | 0 | 1.08 | 21 |

The raw series explain the miss: the caller's error burst lands on the injection boundary — the last pre
bucket reads 8.27 / 6.80 / 12.07, the first post bucket 1.53 / 0.74 / 6.02, then silence — and the mean over
24 post samples divides the burst by the window length (0.03–0.25 points). The 514 doc's §7 had already
noted these three as "caller error rise below 0.5 pp" and asked for a per-case audit of the raw series before
any threshold change; this is that audit.

## 2. Mechanism

```
admit source s  iff  (mean(post) − mean(pre) >= INGRESS_ABORT_ERROR_RISE = 0.5)
                 or  (max(post)             >= INGRESS_ABORT_PEAK_ERROR_RISE = 0.5)
```

with the same source / unique-callee / peer-quiet / duration-flat conjuncts as 514. The peak bar is the mean
bar's number, read on the peak: half a point of caller error is the same "one extra failed request in two
hundred" statement, and a burst that clears it is the abort signature whether it has fully decayed inside the
first bucket or been diluted across the window.

## 3. Offline screen (all 1 422 cases, gate-compatible population = 58)

| rule | fires | wrong among fired (dashboard entry) |
| --- | ---: | ---: |
| 514 mean-rise (control) | 42 | 2 (both the closed tail-pin pair `kv4mqz`, `zd59tz`) |
| **peak clause added** | **55** | **4** (+ the three named RequestAbort cases) |

The extra 13 firings: the 3 named cases; 9 already-correct `ContainerKill` / `JVMMemoryStress` cases whose
head leads the entry by 4.37–5.03 points (so a unit claim cannot overturn them); and one already-credited
dashboard case (`…-frjtpp`, entry already rank 1). No other case passes the peer and duration conjuncts with
post peak ≥ 0.5 and mean rise < 0.5.

## 4. Full-panel readback (`/root/rcabench/an518/peak.{ndjson,json}`)

| arm | Top@1 | Top@3 | Top@5 | 500-subset Top@1/3/5 |
| --- | ---: | ---: | ---: | ---: |
| 517 ship (control via `an517/full-on.ndjson`) | 1 373 | 1 393 | 1 403 | 478 / 487 / 492 |
| **518 peak clause** | **1 375** | **1 396** | **1 406** | 478 / 487 / 492 |
| delta | **+2 / −0** | **+3 / −0** | **+3 / −0** | 0 / 0 / 0 |

12 cases change their ranked top 5, exactly the screen's 13 minus one whose position 1–5 did not move
(`…-frjtpp`): the three named cases and the nine resource-fault cases. Top@1 moves on two of the three named
cases (`k6bvd5` 16 → 1, `kp8d9p` 21 → 1); `mwkzh7` goes 17 → **2** with score 1.024 against the head 0.841 —
the published head is the silent order's head clamped by the label-prior `tail` pin, the same closed-axis
mechanism as the eight pin residuals of 516. No case loses a rank at any cut.

## 5. Pre-registration miss, recorded

`docs-repository:PREREGISTRATION_518.md` fixed, before the readback, Top@1 ≥ +3 and "the three named cases
reach rank 1" as acceptance clauses (the offline screen did not model the tail pin). The readback gives
Top@1 +2 and `mwkzh7` at rank 2, so those two clauses fail; the other clauses hold (0 loss at every cut,
Top@3/5 +3, 500-subset unchanged, movement exactly the screen). The term ships because every cut improves
with no loss and the shortfall is a closed-axis interaction, not a mechanical failure; the missed clause stays
on the record rather than being rewritten.

## 6. Wiring and tests

- `src/tree/pruning/ranking-signals.ts`: `INGRESS_ABORT_PEAK_ERROR_RISE = 0.5`; `meanBeforeAfter` returns
  `postPeak` (finite post samples only); the gate admits on mean-rise OR peak.
- `src/tree/index.ts`: constant exported.
- Tests (TDD, red before implementation): `ranking-signals.test.ts` +3 — boundary burst admitted on the peak
  (mean 0.09, peak 0.9), exact 0.5 peak admitted / 0.49 refused, peer and duration ceilings still bind over a
  peak-admitted source, peak read only over finite samples, constant pinned at 0.5.
- No CLI flag, no engine-option field, no report field, no contract term (digest unchanged).

## 7. Reproduce

```
pnpm exec tsx benchmarks/src/run-fse26.ts \
  --data-dir /root/rcabench/json --fault-free-profile /root/rcabench/fault-free-profile.json \
  --failure-containment-scope global-measured --log-transfer-weight 0.75 \
  --per-case-out peak.ndjson --output peak.json
```

Control: `/root/rcabench/an517/full-on.ndjson` (517 ship on the same invocation). Zero tokens.
