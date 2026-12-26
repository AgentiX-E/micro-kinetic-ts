# RCAEval's indicator column: what the benchmark's own scorer can and cannot award

**Status:** decided — this project reports the **service-level** panel and does not claim the indicator-level one, and
the reason is in the benchmark's scorer rather than in this engine. Everything below is read from RCAEval's source at
`main` (`main.py`, `RCAEval/benchmark/scoring.py`, `RCAEval/benchmark/evaluation.py`, `RCAEval/classes/graph.py`) and
from this repository's own measurements of the corpus it ranks.

## 1. The two panels

`main.py` builds **two** evaluators per case and adds the same ranking to both:

```python
s_ranks = service_ranks(ranks)
f_ranks = indicator_ranks(ranks)
s_evaluator.add_case(ranks=s_ranks, n_candidates=n_service, answer=Node(service, "unknown"))
f_evaluator.add_case(ranks=f_ranks, n_candidates=n_metric,  answer=Node(service, fault))
```

and only one of them compares entities alone:

```python
service_ranks = [n.entity for n in ranks]          # add_case, coarse-grained branch
self._accuracy_service[k] += int(service_answer in service_ranks[:k])
```

so the **service** panel is a comparison of service names, while the **indicator** panel compares `Node`s, whose
equality is a tuple equality:

```python
def __eq__(self, obj):
    return self.entity == obj.entity and self.metric == obj.metric
```

## 2. What the indicator panel expects

`indicator_ranks` does not read an annotation: it **re-derives** the indicator from the candidate's own name, taking
the **second `_`-delimited token**:

```python
return [Node(x.split("_")[0], x.split("_")[1] if "_" in x else "unknown") for x in ranks]
```

The answer's indicator is the **fault name** for every fault type except `disk`:

```python
if fault in ("cpu", "mem", "socket"): return fault
if fault in ("delay", "loss"):        return "latency"     # fault_to_indicator, used for disk below
if fault == "disk":                   return "latency" if dataset in RE1_DATASETS else "diskio"
```

and `main.py` passes `Node(service, fault)` for the general case, `Node(service, disk_metric)` only for `disk`. So on
RE1 the four answer tokens that can be earned are `cpu`, `mem`, `delay`, `loss`, and — for disk — `latency`.

## 3. Why RE1's indicator panel cannot award three of its five fault types

A case's candidate set is its own metric columns. On RE1 the per-service vocabularies this repository has recorded are
`cpu`, `mem`, `workload`, `latency-50`, `latency-90` (`docs/anomaly-composition.md` §3 prints all five for
`adservice`) plus one further channel that is not a latency name — the band counts **six** channels per OnlineBoutique
service (84 over 14 services, `docs/cell-band.md` §8). **No family in that vocabulary has `delay`, `loss` or `latency`
as its token:**

| fault  | answer token on RE1 | a RE1 column that can carry it |
| ------ | ------------------- | ------------------------------ |
| `cpu`  | `cpu`               | `<svc>_cpu` — yes              |
| `mem`  | `mem`               | `<svc>_mem` — yes              |
| `delay`| `delay`             | none: the family is `latency-50` / `latency-90` |
| `loss` | `loss`              | none, same reason              |
| `disk` | `latency`           | none, same reason (RE1 carries no disk metric, which is why it is remapped at all) |

So the indicator panel on RE1 is **awardable on 2 of 5 fault types**, and its ceiling for any method that emits the
corpus's own column names is `2/5 = 40%`. That is a property of the scorer, not of a method: `latency-50` is a
well-formed indicator and `Node("api", "latency-50") != Node("api", "latency")`.

## 4. What follows for this project

1. **We report the service panel.** `666/735 = 90.61%` is a service-level `AC@1`, which is the coarse-grained branch of
   `add_case`, and every cell in `docs/sota-comparison.md` is that quantity. The comparison to PRISM's 68% and to the
   per-system table of `arXiv:2610.05009` is a comparison of the same panel.
2. **We do not claim an indicator number**, and a competitor's indicator number is not a stronger claim than our
   service number — on this suite it is a different, partly unawardable quantity.
3. **If the indicator panel is ever wanted**, the candidate names must be emitted in the benchmark's own vocabulary
   (`<svc>_<fault token>`), which is a naming decision and not an accuracy one, and it must be reported beside the
   ceiling rather than beside the raw fraction. Lowering `isLatencyChannel`'s union to a single token to chase that
   naming would break the pass on the quantiles the corpus actually carries; the union stays.

## 5. The one step this document does not verify

Whether the **Parquet copy** on Hugging Face renames the families (`latency-50` → `latency`) before a method sees them.
The sandbox this was written in reaches `api.github.com` and not `huggingface.co`, so the check was not run; the RE1
JSON layout — which is what every number in this repository is computed on — is the family set measured above. The
check is one line against `cases.parquet` plus `read_metrics` on a single delay case, and it would only make the ceiling
*higher*, never lower, for a method that emits what the copy hands it.
