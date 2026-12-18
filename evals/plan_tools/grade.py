"""Grade one /plan output against a case's acceptable answers. Pure functions, no API calls.

Metrics (each 0 or 1 per case):
  all_correct    headline: schema valid AND tools+args match an acceptable answer AND listen_again right
  schema_valid   the response parsed into the Pydantic Plan model
  tools_correct  the tool sequence matches an acceptable answer (names and order)
  args_correct   tools_correct AND every arg rule passes for that answer
  listen_ok      listen_again matches (or the case doesn't grade it)
  no_drops       the server's validator dropped no tool call for missing/invalid args
  refused        Claude refused (stop_reason == "refusal")
"""

import re

METRICS = ["all_correct", "schema_valid", "tools_correct", "args_correct", "listen_ok", "no_drops", "refused"]


def _norm(value) -> str:
    return re.sub(r"\s+", " ", str(value).lower()).strip()


def check_arg(value, rule: dict) -> bool:
    if value is None:
        return False
    if "eq" in rule:
        want = rule["eq"]
        return value == want if isinstance(want, (int, float)) and not isinstance(want, bool) else _norm(value) == _norm(want)
    text = _norm(value)
    if "has" in rule:
        return all(_norm(term) in text for term in rule["has"])
    if "has_any" in rule:
        return any(_norm(term) in text for term in rule["has_any"])
    raise ValueError(f"Unknown arg rule: {rule}")


def _match(calls: list[dict], alternative: dict) -> tuple[bool, bool]:
    """(tool sequence matches, tool sequence and all arg rules match) for one acceptable answer."""
    want = alternative["tools"]
    if [c["tool"] for c in calls] != [w["tool"] for w in want]:
        return False, False
    for call, w in zip(calls, want):
        for name, rule in (w.get("args") or {}).items():
            if not check_arg((call.get("args") or {}).get(name), rule):
                return True, False
    return True, True


def effective_listen_again(out: dict) -> bool:
    # The extension stops listening on end_conversation even if listen_again is true (brain.js).
    return bool(out["listen_again"]) and not any(c["tool"] == "end_conversation" for c in out["tool_calls"])


def grade(case: dict, out: dict | None, *, refused: bool = False) -> dict:
    """`out` is plan_command's dict (tool calls after the server's validator), or None if nothing parsed."""
    if out is None:
        return {m: 0 for m in METRICS} | {"refused": int(refused), "no_drops": 0}
    matches = [_match(out["tool_calls"], alt) for alt in case["expect"]]
    tools_ok = any(t for t, _ in matches)
    args_ok = any(a for _, a in matches)
    listen_ok = case["listen_again"] is None or effective_listen_again(out) == case["listen_again"]
    g = {
        "schema_valid": 1,
        "tools_correct": int(tools_ok),
        "args_correct": int(args_ok),
        "listen_ok": int(listen_ok),
        "no_drops": int(not out.get("problems")),
        "refused": 0,
    }
    g["all_correct"] = int(g["schema_valid"] and args_ok and listen_ok)
    return {m: g[m] for m in METRICS}


def oracle_output(case: dict) -> dict:
    """A plan built from the case's first acceptable answer: must score all_correct = 1 (grader self-test)."""
    alt = case["expect"][0]
    calls = []
    for w in alt["tools"]:
        args = {k: None for k in ("query", "site", "target", "number", "direction", "question")}
        for name, rule in (w.get("args") or {}).items():
            args[name] = rule.get("eq", " ".join(rule.get("has", [])) or (rule.get("has_any") or [""])[0])
        calls.append({"tool": w["tool"], "args": args})
    listen = case["listen_again"] if case["listen_again"] is not None else True
    return {"intent": "oracle", "tool_calls": calls, "reply": "ok", "listen_again": listen, "problems": []}


def null_output(case: dict) -> dict:
    """A constant 'do nothing, keep listening' plan: the do-nothing baseline any real model must beat."""
    return {"intent": "null", "tool_calls": [], "reply": "", "listen_again": True, "problems": []}
