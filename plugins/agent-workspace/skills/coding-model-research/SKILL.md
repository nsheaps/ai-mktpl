---
name: coding-model-research
description: Research, benchmark, and compare LLM pricing, context windows, and agentic coding performance across OpenRouter and coding leaderboards, then update the local model reference report and optional Claude Code slot recommendations. Use monthly or whenever the user asks to refresh, audit, or find the best coding models for Claude Code.
---

# Monthly Coding Model & OpenRouter Research Workflow

Follow this workflow to gather live model pricing, verify agentic coding benchmarks, and update the local reference file (`claude-code-model-report.md` or `.claude/references/claude-code-model-report.md`).

## Step 1: Query Live OpenRouter Catalog & Pricing API

Run the bundled helper script to fetch current models, pricing per 1M tokens, context lengths, and tool-calling support directly from OpenRouter's public API (`https://openrouter.ai/api/v1/models`):

```bash
python3 ${CLAUDE_SKILL_DIR}/scripts/fetch_openrouter_models.py --families kimi deepseek qwen glm claude gpt gemini --tools-only
```

Review the JSON/Markdown output for:

1. **New model releases** (`created` timestamp within the last 30–45 days).
2. **Price drops or tier shifts** in prompt/completion token rates.
3. **Tool-calling support** (`tools` in `supported_parameters`) and `context_length >= 128000`.
4. **Per-provider endpoint health & quantization** via `GET /api/v1/models/{author}/{slug}/endpoints` for top candidates.

## Step 2: Cross-Reference Agentic Coding Benchmarks

Use web search (`WebSearch` / `WebFetch`) to verify real-world software engineering and tool-use performance across independent leaderboards. Prioritize:

1. **SWE-bench Verified / SWE-bench Pro** (real GitHub issue resolution and multi-file patching).
2. **LiveCodeBench / Aider Polyglot Leaderboard** (code editing accuracy, diff format adherence, and cost-per-task).
3. **Terminal-Bench / Tau-bench / BFCL (Berkeley Function Calling Leaderboard)** (CLI execution and multi-step tool-calling reliability).
4. **OpenRouter Programming Category Rankings** (`https://openrouter.ai/rankings?category=programming` or API `category=programming` to see actual developer token share).

## Step 3: Evaluate Candidates for Claude Code Slots

Score candidate models against Claude Code's specific workload requirements:

- **Primary Slot (`opus` / `sonnet`):** Requires `>= 200K` context, top-tier multi-file reasoning, low tool-call syntax failure rate, and prompt caching support.
- **Fast / Sub-Agent Slot (`haiku` / `ANTHROPIC_SMALL_FAST_MODEL`):** Requires low latency, `< $1.00/1M` output tokens, and minimal reasoning-token overhead for frequent file searches, summaries, and git commit messages.

## Step 4: Update Reference Report & Present Diff

1. Locate the existing `claude-code-model-report.md`. Look in the current project or `~/.claude/` directory (create it if missing).
2. Update the **Last Updated** date, **Performance Ranking**, **OpenRouter Pricing & Specification Matrix**, and **Recommended `~/.claude/settings.json` Split**.
3. Summarize what changed since the previous report (new models added, price reductions, or recommended slot swaps) before modifying any active `settings.json` file. Ask for explicit confirmation before editing `~/.claude/settings.json`.
