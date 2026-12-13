---
'@agentix-e/micro-kinetic': minor
---

**BREAKING (pre-1.0).** `WeightCalibrator` and the four symbols only it used — `DEFAULT_CALIBRATOR_CONFIG`,
`DEFAULT_COLLISION_BOOSTS`, `DEFAULT_FUSION_WEIGHTS`, and the `CalibratedWeights` / `TrainingExample` /
`WeightCalibratorConfig` types — are removed, together with `BenchmarkRunner.getCalibrator()`.

The class deprecated itself and the deprecation was the argument: its weights were read by no ranking (the pruner
scores from the flat `RankingWeights`), its "gradient" was the sign of a correctness flag rather than a derivative,
and it was trained on the ground truth of every case inside the evaluation loop, which is leakage. Nothing could
be gained by keeping it, and the ablation battery priced five rows against it — rows whose configuration was
therefore identical to a row printed above them. `benchmarks/src/ablation-rows.ts` now refuses such a table before
the battery's first case; see `docs/ablation-config-audit.md` and `PROGRESS_2026-12-13f.md` in the docs repository.

`BenchmarkRunner`'s constructor loses its fourth parameter: `(container, classifier?, traceValidation?,
useInjectTime = true)`. A caller that passed `undefined` for the calibrator only has to drop that argument; a
caller that passed a calibrator has nothing to migrate to, because the weights never reached a prediction.
