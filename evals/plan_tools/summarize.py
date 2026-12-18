"""Summarize benchmark runs into .claude/hillclimb/plan-tools/report.md (no API calls).

Scores are averaged per case over reps, then over cases; 95% CIs are a seeded bootstrap over cases.
Truncated rows are counted but left out of the means; attempts in errors.jsonl are counted separately.
"""

import json
import random
import statistics
import sys
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from grade import METRICS  # noqa: E402

FLOW_DIR = HERE.parents[1] / ".claude" / "hillclimb" / "plan-tools"
PRICES = {  # $ per million tokens (input, output); cache reads 0.1x input, cache writes 1.25x input
    "claude-sonnet-5-5": (2.00, 10.00),
    "claude-haiku-5-5": (0.10, 0.50),
    "claude-opus-5-5": (4.00, 20.00),
}
LABELS = {
    "all_correct": "All correct", "schema_valid": "Schema valid", "tools_correct": "Right tools",
    "args_correct": "Right args", "listen_ok": "listen_again", "no_drops": "No dropped calls", "refused": "Refused",
}


def load_variant(vdir: Path):
    rows = [json.loads(l) for l in (vdir / "results.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
    errors_path = vdir / "errors.jsonl"
    errors = [json.loads(l) for l in errors_path.read_text(encoding="utf-8").splitlines() if l.strip()] if errors_path.exists() else []
    done = {(r["prompt_id"], r["rep"]) for r in rows}
    errors = [e for e in errors if (e["prompt_id"], e["rep"]) not in done]  # superseded by a later success
    meta = json.loads((vdir / "meta.json").read_text(encoding="utf-8"))
    return meta, rows, errors


def per_case(rows, metric):
    by = defaultdict(list)
    for r in rows:
        if r["status"] == "ok":
            by[r["prompt_id"]].append(r["grade"][metric])
    return {k: sum(v) / len(v) for k, v in by.items()}


def bootstrap_ci(values, n=4000, seed=7):
    if not values:
        return (float("nan"), float("nan"))
    rng = random.Random(seed)
    means = sorted(sum(rng.choices(values, k=len(values))) / len(values) for _ in range(n))
    return means[int(0.025 * n)], means[int(0.975 * n)]


def cost(rows):
    total = 0.0
    for r in rows:
        u, price = r.get("usage"), PRICES.get(r["model"])
        if not u or not price:
            continue
        p_in, p_out = price
        total += (u["input_tokens"] * p_in + u["output_tokens"] * p_out
                  + u["cache_read_input_tokens"] * p_in * 0.1 + u["cache_creation_input_tokens"] * p_in * 1.25) / 1e6
    return total


def pct(x):
    return "–" if x != x else f"{x * 100:.0f}%"


def main():
    variants = sorted([d for d in FLOW_DIR.iterdir() if d.is_dir() and (d / "results.jsonl").exists()
                       and (d.name == "baseline" or (d.name[1:].isdigit() and d.name.startswith("v")))],
                      key=lambda d: (d.name != "baseline", d.name))
    if not variants:
        sys.exit(f"No results under {FLOW_DIR}")
    data = {v.name: load_variant(v) for v in variants}
    lines = ["# /plan structured-output benchmark", ""]

    # Headline table
    lines += ["| Variant | Model | Cases | Rows ok | Truncated | Errors | " + " | ".join(LABELS[m] for m in METRICS)
              + " | Median latency | p90 latency | Cost/call | Total cost |",
              "|" + "---|" * (10 + len(METRICS))]
    for name, (meta, rows, errors) in data.items():
        ok = [r for r in rows if r["status"] == "ok"]
        cells = []
        for m in METRICS:
            vals = list(per_case(rows, m).values())
            mean = sum(vals) / len(vals) if vals else float("nan")
            lo, hi = bootstrap_ci(vals)
            cells.append(f"{pct(mean)} ({pct(lo)}–{pct(hi)})" if m == "all_correct" else pct(mean))
        lat = sorted(r["latency_s"] for r in ok)
        p50 = statistics.median(lat) if lat else float("nan")
        p90 = lat[min(len(lat) - 1, int(0.9 * len(lat)))] if lat else float("nan")
        c = cost(rows)
        lines.append(f"| {name} | {meta['model']} | {len({r['prompt_id'] for r in rows})} | {len(ok)} | "
                     f"{sum(r['status'] == 'truncated' for r in rows)} | {len(errors)} | " + " | ".join(cells)
                     + f" | {p50:.2f}s | {p90:.2f}s | ${c / max(1, len(rows)):.5f} | ${c:.4f} |")
    lines += ["", "All correct shows the 95% CI (bootstrap over cases). Latency is the successful request only.", ""]

    # Paired comparison
    names = list(data)
    if len(names) >= 2:
        a, b = names[0], names[1]
        ca, cb = per_case(data[a][1], "all_correct"), per_case(data[b][1], "all_correct")
        shared = sorted(set(ca) & set(cb))
        diffs = [cb[k] - ca[k] for k in shared]
        lo, hi = bootstrap_ci(diffs)
        mean = sum(diffs) / len(diffs) if diffs else float("nan")
        lines += [f"**Paired difference, {b} minus {a} (All correct, {len(shared)} shared cases):** "
                  f"{mean * 100:+.0f} points (95% CI {lo * 100:+.0f} to {hi * 100:+.0f}). "
                  + ("The interval includes 0, so this run can't tell the two apart." if lo <= 0 <= hi else "The interval excludes 0."), ""]

    # By category
    tags = sorted({r["tags"][0] for _, rows, _ in data.values() for r in rows})
    lines += ["## All correct by category", "", "| Category | Cases | " + " | ".join(data) + " |", "|---|---|" + "---|" * len(data)]
    for t in tags:
        cells, n = [], 0
        for name, (_, rows, _) in data.items():
            pc = per_case([r for r in rows if r["tags"][0] == t], "all_correct")
            n = max(n, len(pc))
            cells.append(pct(sum(pc.values()) / len(pc)) if pc else "–")
        lines.append(f"| {t} | {n} | " + " | ".join(cells) + " |")

    # Failures
    lines += ["", "## Cases that failed at least once", ""]
    for name, (meta, rows, errors) in data.items():
        bad = [r for r in rows if r["status"] != "ok" or not r["grade"]["all_correct"]]
        lines += [f"### {name} ({meta['model']}): {len(bad)} failing rows", ""]
        if bad:
            lines += ["| Case | Rep | Transcript | Got | listen_again | Failed checks | Trace |", "|---|---|---|---|---|---|---|"]
        for r in sorted(bad, key=lambda r: (r["prompt_id"], r["rep"])):
            got = r["meta"]["got"]
            got_s = "; ".join(f"{c['tool']}({', '.join(f'{k}={v}' for k, v in c['args'].items())})" for c in got) if got is not None else f"_{r['meta'].get('note')}_"
            failed = [LABELS[m] for m in METRICS if m not in ("all_correct", "refused") and not r["grade"][m]]
            if r["grade"]["refused"]:
                failed.append("Refused")
            trace = f"{name}/traces/{r['prompt_id']}_rep{r['rep']}.json"
            lines.append(f"| {r['prompt_id']} | {r['rep']} | {r['prompt']} | {got_s or '(no tools)'} | "
                         f"{r['meta']['listen_again']} | {', '.join(failed) or r['status']} | [{trace}]({trace}) |")
        for e in errors:
            lines.append(f"| {e['prompt_id']} | {e['rep']} | – | – | – | error: {e['failure']} {e['detail']} | – |")
        lines.append("")

    out = FLOW_DIR / "report.md"
    out.write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines[:8]))
    print(f"\nFull report: {out}")


if __name__ == "__main__":
    main()
