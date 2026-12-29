# Resource-channel corroboration — the callee-promotion arm

**Status: arm implemented, measured, refused.** Shipped default is `calleeResourcePromotion = off`; the nine
cells stay at 711/735 and the configuration digest is unchanged by the arm's outcome. The statistic
(`tree/causal/resource-corroboration.ts`) is exported from `./tree` and reads only the case's own telemetry.

## 1. What the statistic is

For every service and every RESOURCE channel (`cpu`, `mem`, `diskio`, `socket`), the table records

```
rise = median(post) / median(pre)
z    = (median(post) − median(pre)) / populationStdDev(pre)
```

with `pre` the samples strictly before the injection anchor and `post` the rest
(`DEFAULT_CHANNEL_RISE_MIN_SAMPLES = 3` finite samples each side; a non-positive baseline median, a zero
baseline deviation or an unplaceable boundary is an absence, and a repeated label keeps the first reading).
A service is **corroborated** when at least one resource channel clears both floors
(`DEFAULT_RESOURCE_RISE_FLOOR = 1.2`, `DEFAULT_RESOURCE_Z_FLOOR = 20`); the table keeps the channel with the
largest `z`.

## 2. The rule

`promoteCorroboratedCallee(order, calleesOf, table)` — when the reported head carries NO corroboration of its
own, the highest-ranked scored callee (an outgoing edge of the head) that IS corroborated takes position 1;
every other candidate keeps its relative order. A corroborated head, an empty table or an absent corroborated
callee leaves the order untouched. The table is built by `buildFaultGraph` only when
`calleeResourcePromotion === 'on'`, so the shipped `off` pays nothing.

## 3. Why a resource channel

Register §487 counted the remaining 24 misses of the 711/735 configuration: 20 are `loss`, 12 of those have
the predicted head as a direct **caller** of the truth, and on 20 of 24 the winner is purely louder on
`selfAnomalyLog1p`. A caller's latency is downstream of its callee; a callee's own resource footprint is not
downstream of its caller — a retransmission buffer grows on the lossy side. The arm asks whether a callee
that carries a sharp, low-noise resource rise while the head carries none is the origin.

## 4. Offline screen (before the engine run)

A Python pre-screen on `metrics.json` over the 384 cases whose head has at least one scored callee measured
the promotion at several floors:

| rise floor | z floor | flips | net |
| ---: | ---: | ---: | ---: |
| 1.1 | 5 | 7 (3 gains, 4 losses) | −1 |
| 1.15 | 5 | 4 (2 gains, 2 losses) | 0 |
| 1.25 | 15 | 3 (2 gains, 1 loss) | +1 |
| 1.2 | 20 | 2 (2 gains, 0 losses) | **+2** |

At the shipped floors the screen predicted exactly two flips, both gains, on the same corpus: a missed
`re1ob_productcatalogservice_disk_5` and `re1ob_productcatalogservice_loss_1` (both `productcatalogservice`,
predicted `recommendationservice`, whose `mem` z is 23.1 / 23.9 and `cpu` z 21.3). The floors were fixed at the
separation band between the gains (z ≥ 21.3) and the lowest false positive (z = 15.3), and the arm was
pre-registered in `docs-repository:PREREGISTRATION_543.md`.

Unit tests: 28 new (`resource-corroboration.test.ts` 25, `callee-resource-promotion.test.ts` 3), 100/100/100/100
coverage on the new module; the reported-config, FSE'26 report, ablation, dispatch-census and anchor-fingerprint
guards stay green.

## 5. Readback (735 cases, local TF-IDF, `--callee-resource-promotion on`)

RE1 362/375 (+2), RE2 261/270 (0), RE3 90/90 (0); **TOTAL 713/735 = 97.01 %** — exactly the pre-registered
point. Flips: the two gains above (truth rank 1). No cell fell and RE3 stayed 90/90.

**Enrolment declined.** The arm cleared the numeric gate — total above 711, no cell down by more than one,
RE3 90/90, no unexplained regression — and the enrolment was declined on a robustness ground recorded here:
both gains rest on a discrimination band one order statistic wide. `z` divides by a population standard
deviation of the pre-window that three samples are enough to place
(`DEFAULT_CHANNEL_RISE_MIN_SAMPLES = 3`), and the separation between the gains (z 23.1 / 23.9 on `mem`, 21.3
on `cpu`) and the lowest false positive in the same screen (z 15.3) is about a third of the floor itself. A
floor calibrated that finely on two `OnlineBoutique` cases is the shape that reverses on the next corpus,
and FSE'26 (1 422 cases) has not been measured under it. The shipped default therefore stays `off`, the
digest `b5c27da508cf` is untouched because `calleeResourcePromotion` prints on the `signals:` line only when
it is not `off`, the FSE'26 record carries it at the shipped reading, and the arm remains dispatchable on the
local runner (`--callee-resource-promotion on`) for a later measurement on FSE'26.

## 6. The resource vocabulary: short labels and OpenTelemetry names (iteration 552)

`resolveResourceChannel(label)` maps a metric label to one of the four channels: a short channel name maps to
itself, and the 18 OpenTelemetry level names in `OTEL_RESOURCE_CHANNEL_NAMES` map to their channel
(`container.cpu.usage` → `cpu`, `jvm.memory.used` → `mem`, `k8s.pod.filesystem.usage` → `diskio`,
`db.client.connections.usage` → `socket`, …). Every other label is not a channel. The table still reports the
short channel name, and the first reading of a channel still wins.

The map is a closed list chosen by two rules, both fixed before its counts were read:

1. **A level gauge, never a cumulative counter.** The statistic is a median(post) / median(pre) ratio; on a
   monotone counter that ratio measures elapsed time, not a rise. Excluded: `k8s.pod.network.io`,
   `k8s.pod.network.errors`, the `hubble_*_total` families, every `*.time` series.
2. **The service's own footprint, never the node's.** A co-tenant can move a node-wide gauge, which is exactly
   the evidence a corroboration must not read. Excluded: `jvm.system.cpu.utilization`,
   `k8s.pod.{cpu,memory}.node.utilization`.

**Why the vocabulary exists.** Iteration 551 armed the rule on FSE'26 for the first time and measured a
byte-identical null: 1 400 / 1 409 / 1 416, 0 of 1 422 cases changed (register §506). The cause was the
vocabulary — RCAEval's `metrics.json` carries the short labels, FSE'26's bridge carries 87 OpenTelemetry metric
names and 0 of 1 422 cases carry any short label — so the table was empty on every case and the arm was the
control by construction.

The change is unconditional (no new option): the published configuration runs `calleeResourcePromotion = off`,
which never builds the table, and RCAEval carries no OTel names, so no measured number moves. The blind
panel under the vocabulary is pre-registered in `docs-repository:PREREGISTRATION_552.md`.
