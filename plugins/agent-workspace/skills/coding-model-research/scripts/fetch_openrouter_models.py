#!/usr/bin/env python3
import argparse
import json
import sys
import urllib.request
from datetime import datetime, timezone

OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"


def fetch_models():
    req = urllib.request.Request(
        OPENROUTER_MODELS_URL,
        headers={"User-Agent": "claude-code-model-research-skill/1.0"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    return payload.get("data", [])


def per_million(price_str):
    try:
        val = float(price_str)
        if val < 0:
            return None
        return round(val * 1_000_000, 4)
    except (TypeError, ValueError):
        return None


def main():
    parser = argparse.ArgumentParser(
        description="Fetch and filter OpenRouter models for Claude Code benchmarking."
    )
    parser.add_argument(
        "--families",
        nargs="+",
        default=["kimi", "deepseek", "qwen", "glm"],
        help="Substrings to match against model ID or name (case-insensitive).",
    )
    parser.add_argument(
        "--tools-only",
        action="store_true",
        help="Only include models supporting the 'tools' parameter.",
    )
    parser.add_argument(
        "--min-context",
        type=int,
        default=64000,
        help="Minimum context length (default: 64000).",
    )
    parser.add_argument(
        "--format",
        choices=["markdown", "json"],
        default="markdown",
        help="Output format.",
    )
    args = parser.parse_args()

    models = fetch_models()
    families = [f.lower() for f in args.families]
    filtered = []

    for m in models:
        mid = m.get("id", "")
        name = m.get("name", "")
        haystack = f"{mid} {name}".lower()
        if families and not any(f in haystack for f in families):
            continue

        ctx = m.get("context_length") or 0
        if ctx < args.min_context:
            continue

        params = m.get("supported_parameters") or []
        if args.tools_only and "tools" not in params:
            continue

        pricing = m.get("pricing") or {}
        prompt_m = per_million(pricing.get("prompt"))
        completion_m = per_million(pricing.get("completion"))
        cache_read_m = per_million(pricing.get("input_cache_read"))

        created_ts = m.get("created")
        created_iso = (
            datetime.fromtimestamp(created_ts, tz=timezone.utc).strftime("%Y-%m-%d")
            if isinstance(created_ts, (int, float))
            else "unknown"
        )

        filtered.append(
            {
                "id": mid,
                "name": name,
                "created": created_iso,
                "context_length": ctx,
                "prompt_per_1m": prompt_m,
                "completion_per_1m": completion_m,
                "cache_read_per_1m": cache_read_m,
                "supports_tools": "tools" in params,
                "supports_reasoning": "reasoning" in params or "include_reasoning" in params,
            }
        )

    filtered.sort(key=lambda x: (x["created"], -(x["prompt_per_1m"] or 0)), reverse=True)

    if args.format == "json":
        print(json.dumps(filtered, indent=2))
        return

    print(f"# OpenRouter Coding Model Snapshot ({datetime.now(timezone.utc).strftime('%Y-%m-%d')})\n")
    print("| Model ID | Created | Context | Input / 1M | Output / 1M | Cache Read / 1M | Reasoning |")
    print("| :--- | :--- | :--- | :--- | :--- | :--- | :--- |")
    for item in filtered:
        inp = f"${item['prompt_per_1m']:.4g}" if item["prompt_per_1m"] is not None else "Dynamic"
        out = f"${item['completion_per_1m']:.4g}" if item["completion_per_1m"] is not None else "Dynamic"
        cache = f"${item['cache_read_per_1m']:.4g}" if item["cache_read_per_1m"] is not None else "—"
        reas = "Yes" if item["supports_reasoning"] else "No"
        print(
            f"| `{item['id']}` | {item['created']} | {item['context_length']:,} | {inp} | {out} | {cache} | {reas} |"
        )


if __name__ == "__main__":
    main()
