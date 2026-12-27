# The corroborated head-pin release — verdict

**Status: shipped as the engine default since iteration 535 at `labelPriorHeadPin = corroborated`.**
Pre-registered in `docs-repository:PREREGISTRATION_520.md` (written before the readback).

## Mechanism

`labelPriorJurisdiction = 'tail'` lets the prior reorder positions `2..n` and then clamps the silent order's
head back to position 1 (`pinHeadFirst(liveOrder, silentOrder[0].serviceId)`). That clamp is what keeps
`Top@1` invariant by construction, and it is also what holds down a promotion the case's own evidence
supports: when the prior lifts the entrance (`ts-ui-dashboard`) to the fused head, the pin returns the head
to whichever service the silent order named.

The new option `labelPriorHeadPin: 'always' | 'corroborated'` (`LABEL_PRIOR_HEAD_PINS`,
`isLabelPriorHeadPin`) decides that clamp under `tail`:

```
  liveHead      = liveOrder[0].serviceId
  silentHead    = silentOrder[0].serviceId
  entranceCredit = liveHead has a term in HEAD_PIN_CORROBORATION_TERMS = ['ingressAbort', 'fanout']
                   with weight > 0 && slope >= 1
  unseenWindow   = isUnseenHead(labelPrior, silentHead)          // count === 0 in the labelled history
                   && 0 <= indexOf(liveOrder, silentHead) < HEAD_PIN_UNSEEN_RELEASE_WINDOW (10)
  released       = labelPriorHeadPin === 'corroborated' && (entranceCredit || unseenWindow)
  reported       = released ? liveOrder : pinHeadFirst(liveOrder, silentHead)
```

* `always` — the 519 behaviour; reachable as the pre-535 ablation (`--label-prior-head-pin always`).
* `corroborated` — the engine default since iteration 535 (`DEFAULT_LABEL_PRIOR_HEAD_PIN = 'corroborated'`), flag
  `--label-prior-head-pin`, report field `labelPriorHeadPin`, `signals:` token `labelPriorHeadPin=corroborated`,
  workflow knob `labelpriorheadpin` in the packed `anomaly_knobs` block (RCAEval) and `label_prior_head_pin` input
  (FSE'26).

Both corroboration terms are **entrance-scope**: `fanout` credits only nodes with a source inbound edge and
`ingressAbort` fires on the ingress's own abort evidence. A saturated share (1.0) on either says the fused
head is the entry the case's telemetry points at, not just the label distribution's favourite. The corridor
reads the existing term ledger: `DECLARED_TERMS` stays 25, no `SCORE_TERMS` entry, no contract change. The
golden RCAEval runner forwards the option and prints `labelPriorHeadPin=` on its `signals:` line; the
configuration digest moved `2e63c55259e4 → 4bcbb9b5d30a` when `corroborated` became the engine default in
iteration 535.

## Why the release is corroborated rather than blanket

Removing the pin everywhere (`labelPriorJurisdiction = everywhere`) was re-measured on the 519 reconstructed
terms: **+7 / −6** (net +1, 1 392 → 1 393). The six losses are cases whose live head carries no saturated
entrance evidence (`NetworkDelay` ×4 with live heads `ts-seat-service` / `ts-basic-service`,
`NetworkBandwidth` `ts-travel-service`, `NetworkPartition` `ts-ui-dashboard`). The release therefore has to
be conditioned on the evidence that names the promoted head, and `corroborated` is exactly that condition.

## Offline screen (519-reconstructed terms, all 1 422 cases)

Reconstruction: `an519/base-on-terms.ndjson` + `filesystemRise` share (`an519/fs_usage.json`, weight 3),
verified against `/root/rcabench/an519/full-fs.ndjson`'s `top1Score` (1 368/1 422 exact; the 54 others are
the structural-pass cases where `ranked[0]` is not the score-max by construction).

The corpus has **30** cases where live head ≠ silent head. `corroborated` fires on **7** of them, all seven
`ts-ui-dashboard` promotions and all seven Top@1 gains with zero losses:

| case | fault | silent head | live head (= truth) | silent gap | prior advantage |
| --- | --- | --- | --- | ---: | ---: |
| `ts2-ts-ui-dashboard-response-abort-kv4mqz` | `HTTPResponseAbort` | `ts-verification-code-service` | `ts-ui-dashboard` | 0.048 | 0.371 |
| `ts3-ts-ui-dashboard-response-abort-zd59tz` | `HTTPResponseAbort` | `ts-order-service` | `ts-ui-dashboard` | 0.017 | 0.130 |
| `ts4-ts-ui-dashboard-loss-sh24xz` | `NetworkLoss` | `ts-order-service` | `ts-ui-dashboard` | 0.092 | 0.130 |
| `ts5-ts-order-service-corrupt-bd4p5g` | `NetworkCorrupt` | `ts-assurance-service` | `ts-ui-dashboard` | 0.063 | 0.217 |
| `ts5-ts-preserve-service-partition-kfrmzn` | `NetworkPartition` | `ts-contacts-service` | `ts-ui-dashboard` | 0.019 | 0.234 |
| `ts5-ts-travel-service-partition-vr6f55` | `NetworkPartition` | `ts-food-service` | `ts-ui-dashboard` | 0.012 | 0.110 |
| `ts7-ts-ui-dashboard-request-abort-mwkzh7` | `HTTPRequestAbort` | `ts-route-service` | `ts-ui-dashboard` | 0.006 | 0.189 |

Predicted panel: Top@1 1 392 → **1 399** (98.38 %), Top@3 1 410 and Top@5 1 417 unchanged (all seven were
rank 2), residuals 30 → 23. Predicted 500-case Follow-the-Trace subset: 485 / 492 / 496 → **487 / 492 / 496**
(`bd4p5g`, `vr6f55`).

## Disclosures

- **Derived from the residuals.** The corroboration terms (`ingressAbort`, `fanout`) and the full-share bar
  were chosen after reading the seven residual cases. The claim tested is limited to: *on this panel, the
  release converts exactly those seven at zero loss*; no generality beyond the panel is claimed.
- **Order side effect.** Releasing the pin restores the fused order at every position, not only position 1:
  the silent head moves back to its live position and the remaining positions follow `liveOrder`. The
  pre-registered clause 3 fences the affected set to the seven cases.

## Outcome

Full-panel readback through the shipped CLI (`--log-transfer-weight 0.75 --filesystem-rise-weight 3
--label-prior-head-pin corroborated`, `/root/rcabench/an520/full-cp.ndjson`):

| arm | Top@1 | Top@3 | Top@5 | 500-case subset |
| --- | ---: | ---: | ---: | ---: |
| 519 ship (`always`) | 1 392 | 1 410 | 1 417 | 485 / 492 / 496 |
| 520 `corroborated` | **1 399** | 1 410 | 1 417 | **487 / 492 / 496** |
| delta | **+7 / −0** | +0 / −0 | +0 / −0 | +2 / +0 / +0 |

Panel Top@1 = **98.38 %** (1 399 / 1 422); 500-case subset 97.40 / 98.40 / 99.20 %. All seven moved cases are
rank 2 → 1 with truth `ts-ui-dashboard`, exactly the pre-registered seven: `kv4mqz`, `zd59tz`, `sh24xz`,
`bd4p5g`, `kfrmzn`, `vr6f55`, `mwkzh7` (the two in the 500-case subset are `bd4p5g`, `vr6f55`). Residuals
30 → 23 (`NetworkBandwidth` 9, `NetworkPartition` 4, `NetworkCorrupt` 3, `TimeSkew` 2,
`HTTPRequestReplaceMethod` 2, `HTTPResponseReplaceCode` 1, `DNSRandom` 1, `NetworkDelay` 1).

Every clause of the decision rule holds, so the change is accepted and shipped with no miss:

1. Top@1 +7 (≥ +5) with zero losses and no Top@3 / Top@5 loss.
2. 500-case subset loses no case at any cut (485 → 487 at Top@1, 492 and 496 unchanged).
3. Every case that changes its ranked top 5 is one of the seven; the set is exact.
4. The `--label-prior-head-pin always` arm's per-case artifact is **byte-identical** to the 519 ship
   (`md5 1aeb9428105f215ae542394150affefc`, all 1 422 rows).

## Iteration 535 — the bounded unseen witness, and the shipped default

Iteration 533 pre-registered a symmetric `unseen` release (release whenever the silent head is unseen) and
**refused** it in full: it lost 7 Top@1 on FSE'26 because the vocabulary replacement turned `corroborated` off,
and it lost Top@5 on Cloud-OpsBench because it released an unseen silent head the fused order had buried at
rank 18 (`trainticket_performance_17`, whose truth is that head). Iteration 535 keeps the vocabulary and the
entrance-credit route, adds the unseen route **only inside the fused top-10 head window** (zero-based rank < 10,
`HEAD_PIN_UNSEEN_RELEASE_WINDOW`), and ships `corroborated` as the engine default. Measured readbacks:
the strict semantic nine cells (battery `52077448945` at `a19e97da`) read **695/735 = 94.56%** against
`always` 669/735 = 91.02%, every cell up or level at every depth; the FSE'26 panel stays **1 395 / 1 409 /
1 416** (its 7 triggers are entrance-credit releases, the unseen route fires 0 times); the three Cloud-OpsBench
`tail` arms gain one Top@1 each (`enrolled 84 → 85`, `logs-side-channel 84 → 85`, `logs-count 83 → 84`) with no
loss at Top@3/Top@5; and the weight-0, `everywhere` and `gate` arms are unchanged. `always` stays reachable for
ablation, and every artifact's `signals:` line names the policy (`labelPriorHeadPin=corroborated`).
