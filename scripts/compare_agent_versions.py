"""Сравнение парных прогонов одного набора задач. Не смешивает локальные и сетевые результаты."""

from __future__ import annotations

import argparse
import json
import statistics
from pathlib import Path


def compare(before: dict, after: dict) -> dict:
    for key in ("suite", "kind", "profile"):
        if not before.get(key) or before[key] != after.get(key):
            raise ValueError(f"Несопоставимые отчёты: {key}")

    def index(report):
        rows = {(item["scenario"], item["repetition"]): item for item in report["results"]}
        if not rows or len(rows) != len(report["results"]):
            raise ValueError("Повтор или отсутствие измерения")
        return rows

    a, b = index(before), index(after)
    if a.keys() != b.keys():
        raise ValueError("Состав задач или число повторов различаются")

    def summary(data):
        results = list(data.values())
        times = sorted(r["duration_seconds"] for r in results if "duration_seconds" in r)
        outcomes = {}
        for r in results:
            outcomes.setdefault(r["scenario"], set()).add(r["oracle_passed"])
        stats = {"runs": len(results), "passed": sum(r["oracle_passed"] for r in results),
                 "tasks": len(outcomes), "unstable": sorted(k for k, v in outcomes.items() if len(v) > 1),
                 "timed": len(times), "median_ms": round(statistics.median(times)*1000, 1) if times else None,
                 "p95_ms": round(times[(95 * len(times) - 1) // 100] * 1000, 1) if times else None,
                 "extra_files": sum(len(r.get("extra_files", [])) for r in results)}
        for key in ("logical_model_requests", "tool_calls", "internal_context_json_bytes", "input_tokens",
                    "cached_tokens", "output_tokens", "reasoning_tokens", "api_cost"):
            values = [r.get(key) for r in results]
            stats[key] = sum(values) if None not in values else None
        return stats

    return {"kind": before["kind"], "suite": before["suite"],
            "before": {"version": before["version"], **summary(a)},
            "after": {"version": after["version"], **summary(b)},
            "regressions": sorted(key for key in a if a[key]["oracle_passed"] and not b[key]["oracle_passed"]),
            "improvements": sorted(key for key in a if not a[key]["oracle_passed"] and b[key]["oracle_passed"])}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("reports", type=Path, nargs=2)
    args = parser.parse_args()
    print(json.dumps(compare(*(json.loads(p.read_text()) for p in args.reports)), ensure_ascii=False, indent=2))
