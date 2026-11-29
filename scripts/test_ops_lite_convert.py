"""Tests for the OPS-Lite (OpenRCA 2.0) datapack adapter.

OPS-Lite is the RCABench board's SECOND population (500 cases, benchmark id
`ops-lite-fault-service-seed42`). Its datapacks share the FSE'26 observability
schema (the same normal/abnormal Parquet columns) but differ in three places the
FSE'26 bridge hard-codes:

  * `fault_type` is a STRING (e.g. "hybrid"), not an integer index into
    `FAULT_TYPES`;
  * ground truth lives in `injection.json:ground_truth[].service` as a SET
    (every case is a hybrid with two root services), not in the datapack name;
  * the case name is an opaque `batch-*` id, so `get_service_name` would raise.

The adapter reuses the bridge's Parquet readers unchanged and owns ONLY these
three differences. These tests pin them so a future edit cannot silently score
OPS-Lite under the FSE'26 single-label rule.
"""

from __future__ import annotations

import pytest

from ops_lite_convert import (
    OPS_LITE_FAULT_CATEGORY,
    ops_lite_category,
    ops_lite_fault_type,
    resolve_ops_lite_ground_truth,
)


def injection(overrides=None):
    base = {
        "name": "batch-01KQHDBB5Y8K69Z13G7VSWG9FS",
        "fault_type": "hybrid",
        "category": "hs",
        "ground_truth": [
            {"service": ["profile"], "container": ["hotel-reserv-profile"]},
            {"service": ["geo"], "container": ["hotel-reserv-geo"]},
        ],
        "engine_config_summary": [
            {"app": "profile", "chaos_type": "PodFailure"},
            {"app": "geo", "chaos_type": "PodFailure"},
        ],
    }
    if overrides:
        base.update(overrides)
    return base


def test_ground_truth_is_the_service_set_not_the_datapack_name():
    gt = resolve_ops_lite_ground_truth(injection())
    assert gt == ["profile", "geo"]


def test_ground_truth_deduplicates_repeated_services():
    inj = injection({
        "ground_truth": [
            {"service": ["geo"]},
            {"service": ["geo", "profile"]},
        ],
    })
    assert resolve_ops_lite_ground_truth(inj) == ["geo", "profile"]


def test_ground_truth_reads_the_ts0_dict_shape():
    # ts0-* cases (TrainTicket shape) carry ground_truth as ONE dict with a
    # service list — dual-label for network faults — not a list of roots.
    inj = {
        "fault_type": 18,
        "ground_truth": {
            "container": ["mysql", "ts-train-service"],
            "service": ["mysql", "ts-train-service"],
            "span": ["mysql", "ts-train-service"],
            "function": None,
            "metric": None,
        },
    }
    assert resolve_ops_lite_ground_truth(inj) == ["mysql", "ts-train-service"]


def test_fault_type_maps_ts0_integer_index():
    assert ops_lite_fault_type({"fault_type": 18}) == "NetworkLoss"
    assert ops_lite_fault_type({"fault_type": 5}) == "HTTPRequestAbort"


def test_fault_type_refuses_an_out_of_range_index():
    with pytest.raises(ValueError):
        ops_lite_fault_type({"fault_type": 999})


def test_ground_truth_preserves_first_appearance_order():
    inj = injection({
        "ground_truth": [{"service": ["geo"]}, {"service": ["profile"]}],
    })
    assert resolve_ops_lite_ground_truth(inj) == ["geo", "profile"]


def test_ground_truth_ignores_non_string_service_entries():
    inj = injection({
        "ground_truth": [
            {"service": ["profile", None, 7]},
            {"service": "geo"},  # a string, not a list -> refused
        ],
    })
    assert resolve_ops_lite_ground_truth(inj) == ["profile"]


def test_ground_truth_refuses_a_missing_field_rather_than_guessing_from_name():
    with pytest.raises(ValueError):
        resolve_ops_lite_ground_truth(injection({"ground_truth": None}))


def test_fault_type_is_the_injection_string_not_an_integer_index():
    assert ops_lite_fault_type(injection()) == "hybrid"
    assert ops_lite_fault_type(injection({"fault_type": "PodFailure"})) == "PodFailure"


def test_fault_type_refuses_a_missing_field():
    with pytest.raises(ValueError):
        ops_lite_fault_type(injection({"fault_type": None}))


def test_category_uses_chaos_type_and_folds_hybrid_to_hybrid():
    assert ops_lite_category("hybrid") == "Hybrid"
    assert ops_lite_category("MemoryStress") == "Resource"
    assert ops_lite_category("NetworkDelay") == "Network"


def test_category_map_is_total_over_the_declared_fault_kinds():
    for kind in OPS_LITE_FAULT_CATEGORY:
        assert ops_lite_category(kind) == OPS_LITE_FAULT_CATEGORY[kind]
