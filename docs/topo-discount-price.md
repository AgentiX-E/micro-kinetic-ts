# The topological deduction's price on the nine cells — the operator off, read on all 735

**Status:** measurement-only iteration 541; **no engine behaviour changed** (frozen default `topoDiscount = 1`,
`scope = external`, `gate = 0`, `closure = max`, `precedence = off`, `edgeRise = null`, digest `016f2f1c75c4`).
Pre-registered in `docs-repository:PREREGISTRATION_541.md` before the RE2/RE3 artifacts existed. Artifacts:
`/root/rcabench/an541/{re1,re2,re3}-{loss.jsonl,terms.ndjson}` (local runs, shipped CLI with `--topo-discount 0`)
against the 709/735 baseline of iteration 540 (battery `52272915332`).

## 1. The arm and why it is a control rather than a weight

`topoDiscount = 0` short-circuits `discountedAnomalies` before the operator is built
(`rho === 0 → graph.anomalyScores`), so the arm is **the deduction never ran** by construction: no scope, gate,
closure, precedence or edge test is evaluated. The shipped nine cells were read with this arm off and with it on;
every other option is the shipped one. The 735 cases are the same corpus (`/root/RCAEval-json-735`).

The measurement answers two questions the register held open:

1. **What is the operator worth on the nine cells?** — the operator has always been the pre-deduction control in
   the scope and gate documents (`docs/topo-discount-scope.md`, `docs/topo-discount-gate.md`), and it had never
   been priced end-to-end on the published population.
2. **Does a withheld charge return a zeroed truth at rank 1 or rank 2?** — the register's closure of the
   absent-truth class (`docs/closed-axes-register.md` §411–§415) predicted **rank 2** (`S2`), on the argument that
   the explainer keeps a larger anomaly (2.04–2.23 against the truth's 0.73–1.87) after its charge is removed.

## 2. The nine-cell readback

Shipped (`topoDiscount = 1`, iteration 540) against the operator off (`--topo-discount 0`):

| evaluation        | OnlineBoutique | SockShop | TrainTicket | suite total            |
| ----------------- | -------------: | -------: | ----------: | ---------------------- |
| RE1 (125/system)  |      116 → 116 |  122 → 120 |   123 → 120 | 361 → 356 / 375        |
| RE2 (90/system)   |       86 → 84  |   89 → 86 |    83 → 84  | 258 → 254 / 270        |
| RE3 (30/system)   |       30 → 30  |   30 → 30 |    30 → 30  |  90 → 90 / 90          |
| **overall (735)** | —              | —        | —           | **709 → 700 (96.46 → 95.24 %)** |

- **The operator is worth +9/735 net** (`+5` on RE1, `+4` on RE2, `0` on RE3) — 13 cases it turns from wrong to
  right, 4 it turns from right to wrong.
- **RE3 does not move**: no RE3 truth is charged (§411 census), and the arm gains nothing there either — all
  90 cases are already correct with the operator on.
- Per suite: RE1 `361 → 356` (−5, no gain); RE2 `258 → 254` (−4, 4 gains and 8 losses).
- Per cell: RE1:OnlineBoutique unchanged (116), RE1:SockShop −2, RE1:TrainTicket −3,
  RE2:OnlineBoutique −2, RE2:SockShop −3, RE2:TrainTicket **+1**, and all three RE3 cells unchanged.

## 3. What the operator does, case by case

### 3.1 The 13 charges the ranking needed (operator ON correct, OFF wrong)

| case                                  | fault  | printed top, operator off → printed top, operator on            | how the charge acts                                                                 |
| ------------------------------------- | ------ | --------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `re1ss_carts_loss_5`                  | `loss` | `orders` 0.981 → `carts` 0.862                                  | `orders` leaves the pool (fully charged by `carts`)                                 |
| `re1ss_payment_loss_1`                | `loss` | `orders` 0.140 → `payment` −0.029                               | `orders` leaves the pool (fully charged)                                            |
| `re1tt_ts-route-service_delay_3`      | `delay`| `ts-travel-service` 0.746 → `ts-route-service` 0.547            | `ts-travel-service` is charged down to 0.315 (partial charge)                       |
| `re1tt_ts-train-service_loss_4`       | `loss` | `ts-travel-service` 0.738 → `ts-train-service` 0.517            | `ts-travel-service` is charged down to 0.277 (partial charge)                       |
| `re1tt_ts-travel-service_delay_4`     | `delay`| `ts-route-service` 0.526 → `ts-travel-service` 0.517            | the printed head flips with the charge; both sides sit within 0.008 (0.534 on / 0.526 off for `ts-route-service`) |
| `re2ob_currencyservice_delay_3`       | `delay`| `checkoutservice` 1.278 → `currencyservice` 1.250               | `checkoutservice` leaves the pool (fully charged; 1.278 against the truth's 1.249)  |
| `re2ob_productcatalogservice_delay_1` | `delay`| `recommendationservice` 1.375 → `productcatalogservice` 0.990   | `recommendationservice` leaves the pool (fully charged)                             |
| `re2ob_productcatalogservice_delay_2` | `delay`| `recommendationservice` 1.629 → `productcatalogservice` 0.989   | `recommendationservice` leaves the pool (fully charged)                             |
| `re2ob_productcatalogservice_delay_3` | `delay`| `recommendationservice` 1.383 → `productcatalogservice` 1.033   | `recommendationservice` leaves the pool (fully charged)                             |
| `re2ob_productcatalogservice_socket_1`| `socket`| `recommendationservice` 1.190 → `productcatalogservice` 1.265  | `recommendationservice` leaves the pool; with it off the pool order puts it first    |
| `re2ss_carts_delay_1`                 | `delay`| `front-end` 0.988 → `carts` 1.128                               | `front-end` (and `orders` 0.886) leave the pool; with them off a reorder promotes them |
| `re2ss_carts_delay_3`                 | `delay`| `front-end` 0.963 → `carts` 1.072                               | same shape as `carts_delay_1`                                                       |
| `re2ss_user_loss_2`                   | `loss` | `front-end` 1.721 → `user` 1.189                                | `front-end` is charged from 1.721 to 0.671 (partial charge)                         |

Two mechanisms appear, and the difference matters for any future rule. In **re1ss, re2ob and re2ss carts** the
charged node is (nearly) **removed from the candidate pool** (`share = 1` on a response channel), so the operator
acts as a pool filter; in the two TrainTicket pairs and `re2ss_user_loss_2` the charge only **lowers** the
competitor's score. In several of the pool-removal cases the printed order with the operator off puts the returned
competitor above a higher-scoring truth (e.g. `recommendationservice` 1.190 printed above
`productcatalogservice` 1.265), because a relational reorder or the label-prior head pin promotes it once it is in
the pool — the charge is doing work in the pool and in the passes that read the pool, not only in the score.

### 3.2 The 4 cases the operator deletes or discounts wrongly (operator OFF correct)

| case                                | fault   | truth charged to            | share | shipped (operator on)            | operator off                     |
| ----------------------------------- | ------- | --------------------------- | ----: | -------------------------------- | -------------------------------- |
| `re2ob_checkoutservice_delay_1`     | `delay` | `emailservice` (latency-90) | 1.000 | `emailservice` wins, truth absent | truth **1.4368** vs `emailservice` 1.2235 |
| `re2ob_checkoutservice_delay_2`     | `delay` | `emailservice`              | 1.000 | `emailservice` wins, truth absent | truth **1.4416** vs `emailservice` 0.9631 |
| `re2ob_checkoutservice_delay_3`     | `delay` | `emailservice`              | 1.000 | `emailservice` wins, truth absent | truth **1.4324** vs `emailservice` 0.9602 |
| `re2tt_ts-travel-service_socket_2`  | `socket`| `ts-seat-service` (latency-90) | 0.945 | truth 5th (`0.941 → 0.051`)   | truth **0.4878** vs `ts-order-service` 0.4353 |

On all four the withheld charge restores the truth **at rank 1**, not rank 2. This is the falsification of the
register's `S2` prediction (§415): the prediction counted only the two self-anomaly terms, and the ranking's other
terms decide the restored order. In `re2ob_checkoutservice_delay_1` the truth's `lat` term (`+0.5615`) plus the
smaller prior penalty (`−0.1761` against `−0.2001`) carry it past `emailservice`'s higher self-anomaly
(`log1p 1.1726` against `1.0482`) and its `dualFamily +0.25`; in `socket_2` the truth's restored `selfAnomalyLog1p`
(`0.6633` against `0.6088`) is enough; the shipped prior (`−0.1763` against `−0.1740`) is the only offset.

### 3.3 The zeroed truths that do NOT return to rank 1

Of the six zeroed truths of §411 (`re1ss_orders_loss_4/5`, `re2ss_orders_delay_1`, the three `checkoutservice`
delays), the three checkout delays convert; **`re1ss_orders_loss_4`, `re1ss_orders_loss_5` and
`re2ss_orders_delay_1` stay wrong with the operator off** — their explainer's remaining score still leads. So the
operator is not the whole cause of those three misses: for them the withheld charge is necessary and not
sufficient, and the miss is a ranking miss one level up (the weak-source class of
`docs/loss-weak-source-verdict.md`).

## 4. By fault family

| family   | RE1 (n=75) | RE2 (n=45) | RE3 (n=30) |
| -------- | ---------: | ---------: | ---------: |
| `cpu`    |     75 → 75 |     45 → 45 | —          |
| `delay`  |   74 → 72   |   40 → 37   | —          |
| `disk`   |     74 → 74 |     45 → 45 | —          |
| `loss`   |   63 → 60   |   39 → 38   | —          |
| `mem`    |     75 → 75 |     45 → 45 | —          |
| `socket` | —           |   44 → 44   | —          |
| `f1`–`f5`| —           | —           | 26/13/26/19/6 → 26/13/26/19/6 |

The operator acts only on the response channels it is allowed to read (`latency` / `error` / `delay` / `loss` /
`socket`): `cpu`, `disk` and `mem` are untouched in both suites, and `socket` trades one for one on RE2 (it
recovers `ts-travel-service_socket_2` and loses `productcatalogservice_socket_1`). The whole net gain is
`delay` (`−5`) and `loss` (`−4`).

## 5. What the register predicted, and what the artifact reads

Written in `docs-repository:PREREGISTRATION_541.md` before RE2/RE3 were read, after RE1's −5 was known:

| clause | prediction | readback | verdict |
| ------ | ---------- | -------- | ------- |
| P1 | no gain on RE2; the four zeroed truths stay at rank 2 (§415 `S2`) | **4 gains**: three checkout delays and the partially-charged socket case return at rank 1 | **falsified** |
| P2 | RE2 loses ≥ 3 cases | RE2 loses **8** | holds |
| P3 | RE3 unchanged (90/90) | RE3 unchanged (90/90) | holds |
| P4 | corpus total ≤ 701 | **700** | holds |

The falsification is the reading's content. `S2` was a prediction about the score without the charge, computed
from the self-anomaly terms alone (`2.04–2.23` against `0.73–1.87`); the engine's ranking also carries `lat`,
`dualFamily`, `labelPrior` and the passes that act on the pool, and on three of the four cases those terms place
the restored truth first. The class `§415` closed as "a class move and explicitly not an accuracy move" is
therefore **reopened in the direction of accuracy**: a rule that withheld exactly those four charges would read
**713/735 (+4)**, provided it kept all 13 charges §3.1 names.

## 6. What this opens (not dispatched here)

The population a withholding rule has to separate is small and named: on the four cases the truth is charged
through a channel where its own median latency rose 21.0 / 22.5 / 23.0 / 3.52× while the explainer's median rose
1.67 / 1.67 / 1.67 / 1.01× (`latency-50`, `docs/pool-absence-ledger.md` §11–§12), and the explainer leads on a
channel (`latency-90`) where the caller's median did not move. Whether the 13 charges §3.1 needs have the same
shape is **not measured** — it needs a per-edge channel-rise instrument the deduction does not carry today (the
existing `topoEdgeRise` axis is `null` on every RCAEval case because no span durations are recorded). That is the
next iteration's pre-registration, not this one's change.

## 7. What is not claimed

- **No shipped change.** `topoDiscount` stays 1; the nine cells stay at 709/735.
- **No significance claim.** Nine cases of 735 is 1.2 %; the measurement is a price and an inventory, not a test.
- **No claim beyond the nine cells.** FSE'26 and Cloud-OpsBench were not re-run for this arm; the operator's
  action there remains the one their own documents record.
- The baseline for the diff is the readback of battery `52272915332` (iteration 540): RE1 from the 539 artifact
  (`an539/re1-*`), RE2/RE3 from the 540 artifact (`an540/re2-*`, `an540/re3-*`); all 735 rows agree with the 540
  census, and the operator-off artifacts are the only new runs.
