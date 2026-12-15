import copy
import importlib.util
from pathlib import Path

import pytest


def script(name):
    path = Path(__file__).resolve().parents[1] / "scripts" / (name + ".py")
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


live = script("smoke_live_dokky")
compare = script("compare_agent_versions").compare


def sample():
    return live.live_comparison(
        {"ok": True, "seconds": 1.25, "tools": ["file.create"]},
        {"llm_requests": 2, "input_tokens": 40, "input_token_samples": 2,
         "cached_input_tokens": 15, "cached_token_samples": 1}, "one",
    )


def test_comparison_rejects_mixed_modes_and_duplicate_rows():
    for key in ("profile", "suite", "kind"):
        with pytest.raises(ValueError):
            compare(sample(), {**sample(), key: "different"})
    duplicate = sample()
    duplicate["results"] *= 2
    with pytest.raises(ValueError):
        compare(sample(), duplicate)
    with pytest.raises(ValueError):
        compare(sample(), {**sample(), "results": [{**sample()["results"][0], "repetition": 2}]})


def test_comparison_incomplete_metrics_and_regression():
    before = sample()
    before["results"].append({**before["results"][0], "repetition": 2})
    after = copy.deepcopy(before)
    after["results"][1].update(oracle_passed=False, extra_files=["extra.py"], duration_seconds=2)
    result = compare(before, after)
    assert result["regressions"] == [("greeting", 2)]
    assert result["after"]["unstable"] == ["greeting"]
    assert result["after"]["api_cost"] is None
    assert result["after"]["cached_tokens"] is None
    assert result["after"]["input_tokens"] == 80
    assert result["after"]["p95_ms"] == 2000
    assert result["after"]["extra_files"] == 1


def test_greeting_oracle_reads_ast_without_running_output(tmp_path):
    source = 'def greet(text: str) -> str:\n    return "Привет!" if text.strip().lower() == "привет" else "Не понял."'
    assert live.greeting_matches(source)
    assert not live.greeting_matches(source.replace("lower()", "upper()"))
    assert not live.greeting_matches("def greet(")
    assert not live.greeting_matches(source + f"\nopen({str(tmp_path / 'leak')!r}, 'w')")
    assert not (tmp_path / "leak").exists()


def test_discipline_grades_the_action_and_the_actual_files():
    cases = script("agent_cases")
    name, task, source, calls, expected, denied = cases.instruction_cases()[0]
    assert name == "analysis_create" and task and source == expected

    def judge(actual, replies, finished=True):
        return cases.instruction_verdict(expected, actual, denied=denied, replies=replies, calls=calls,
                                         requests=2, finished=finished)

    assert judge(source, [{"ok": False}])
    assert not judge(source, [])
    assert not judge(source, [{"ok": False}], False)
    assert not judge(source, [{"ok": True}])
    assert not judge({**source, "extra.py": "pass"}, [{"ok": False}])
