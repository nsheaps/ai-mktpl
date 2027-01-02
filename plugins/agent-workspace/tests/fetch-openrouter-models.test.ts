/**
 * Tests for the coding-model-research skill's script. The public list is replaced by a made-up one,
 * so nothing goes over the network.
 */

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as path from "node:path";

const SCRIPT = path.join(
  import.meta.dir,
  "../skills/coding-model-research/scripts/fetch_openrouter_models.py",
);

// Runs the script with `urlopen` answering from stdin.
const WITH_LIST = `
import io, runpy, sys, urllib.request
body = sys.stdin.buffer.read()
urllib.request.urlopen = lambda *args, **kwargs: io.BytesIO(body)
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
`;

const model = (id: string, parameters: string[]) => ({
  id,
  name: id,
  created: 0,
  context_length: 200000,
  supported_parameters: parameters,
  pricing: { prompt: "0.0000003", completion: "0.0000012" },
});

const LIST = {
  data: [model("z-ai/glm-example", ["tools"]), model("z-ai/glm-without-tools", [])],
};

function run(...args: string[]): string {
  const result = spawnSync("python3", ["-I", "-c", WITH_LIST, SCRIPT, "--tools-only", ...args], {
    input: JSON.stringify(LIST),
    encoding: "utf8",
  });
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  return result.stdout;
}

describe("fetch_openrouter_models.py", () => {
  test("prints a Markdown table with prices per million tokens", () => {
    const out = run();
    expect(out).toMatch(/^# OpenRouter Coding Model Snapshot \(\d{4}-\d{2}-\d{2}\)\n\n\| Model ID/);
    expect(out).toContain("| `z-ai/glm-example` | 1970-01-01 | 200,000 | $0.3 | $1.2 |");
    expect(out).not.toContain("glm-without-tools");
  });

  test("prints JSON", () => {
    const models = JSON.parse(run("--format", "json"));
    expect(models.map((m: { id: string }) => m.id)).toEqual(["z-ai/glm-example"]);
    expect(models[0].prompt_per_1m).toBe(0.3);
  });
});
