"""Check cases.json and write CASES.md for review (no API calls)."""

import json
import sys
import typing
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "server"))
from llm import REQUIRED_ARGS  # noqa: E402
from schemas import ToolName  # noqa: E402

data = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))
cases, states = data["cases"], data["states"]
tools = set(typing.get_args(ToolName))
problems = []

ids = Counter(c["id"] for c in cases)
problems += [f"duplicate id {i}" for i, n in ids.items() if n > 1]
texts = Counter(c["transcript"].lower() for c in cases)
problems += [f"duplicate transcript {t!r}" for t, n in texts.items() if n > 1]
for c in cases:
    if c["state"] not in states:
        problems.append(f"{c['id']}: unknown state {c['state']}")
    for alt in c["expect"]:
        for w in alt["tools"]:
            if w["tool"] not in tools:
                problems.append(f"{c['id']}: unknown tool {w['tool']}")
            for need in REQUIRED_ARGS.get(w["tool"], []):
                if need not in (w.get("args") or {}):
                    problems.append(f"{c['id']}: {w['tool']} has no check on required arg {need}")
            for rule in (w.get("args") or {}).values():
                if not set(rule) <= {"eq", "has", "has_any"}:
                    problems.append(f"{c['id']}: bad rule {rule}")

def fmt_tool(w):
    args = ", ".join(f"{k} {next(iter(r))} {next(iter(r.values()))}" for k, r in (w.get("args") or {}).items())
    return f"{w['tool']}({args})" if args else w["tool"]

def fmt_alt(alt):
    return " → ".join(fmt_tool(w) for w in alt["tools"]) or "*(no tool)*"

cats = Counter(c["tags"][0] for c in cases)
expected_tools = Counter(w["tool"] for c in cases for w in c["expect"][0]["tools"])
lines = [
    "# /plan benchmark cases", "",
    f"{len(cases)} cases. Ground truth: hand-written from the README and tool list (not from a model's outputs).", "",
    "**By category:** " + ", ".join(f"{k} {v}" for k, v in sorted(cats.items())), "",
    f"**Tools covered:** {len(expected_tools)} of {len(tools)}. Not covered: "
    + (", ".join(sorted(tools - set(expected_tools))) or "none"), "",
    "Arg checks: `eq` = equals, `has` = contains all, `has_any` = contains one of. "
    "`A | B` = either answer passes. listen_again `–` = not graded.", "",
    "| Id | Category | Said | Tabs fixture | History | Expected | listen_again |",
    "|---|---|---|---|---|---|---|",
]
for c in cases:
    hist = "; ".join(f"“{h['user']}”" for h in c.get("history", [])) or ""
    la = "–" if c["listen_again"] is None else str(c["listen_again"]).lower()
    exp = " **\\|** ".join(fmt_alt(a) for a in c["expect"])
    lines.append(f"| {c['id']} | {', '.join(c['tags'])} | “{c['transcript']}” | {c['state']} | {hist} | {exp} | {la} |")

lines += ["", "## Tab fixtures", ""]
for name, s in states.items():
    lines += [f"**{name}** ({len(s['tabs'])} tabs, {s['group_count']} groups, summary: {'yes' if s['has_summary'] else 'no'})", ""]
    lines += [f"{t['index']}. {t['title']}{' ← active' if t.get('active') else ''}" for t in s["tabs"]]
    lines.append("")

(HERE / "CASES.md").write_text("\n".join(lines), encoding="utf-8")
print(f"{len(cases)} cases, categories: {dict(cats)}")
print(f"tools covered: {len(expected_tools)}/{len(tools)}; not covered: {sorted(tools - set(expected_tools))}")
print("problems:", problems or "none")
