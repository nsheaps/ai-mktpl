/**
 * Tells the call how full the session's context is. No settings hook knows that, so this is a
 * mod: a function that Claude Code itself calls. Where mods don't run, the page shows no number, and
 * everything else goes on. https://code.claude.com/docs/en/plugins/mods/overview
 */

/** What is used here of the module `claude-code`, whose types exist only inside Claude Code. */
type Measured = {
  tokens: number;
  window: number;
  breakdown?: { autoCompactThreshold?: number };
};
type Engine = {
  plugin: { root: string };
  session: { usage(ask: { breakdown: "summary" }): Promise<{ context: Measured }> };
  process: {
    run(command: string[], how: { stdin: string; timeoutMs: number }): Promise<unknown>;
  };
};
type Hook = <E, R>($: Engine, e: E, next: (e: E) => Promise<R>) => Promise<R>;
type On = (event: "session.measure", which: { changed: "context" }, hook: Hook) => void;

export const register = (on: On) => {
  on("session.measure", { changed: "context" }, async ($, e, next) => {
    const result = await next(e);
    try {
      // "summary" is counted on this machine; "full" would send requests.
      const { context } = await $.session.usage({ breakdown: "summary" });
      const about = {
        hook_event_name: "ContextUsed",
        used: context.tokens,
        size: context.window,
        compactsAt: context.breakdown?.autoCompactThreshold,
      };
      const session = `${$.plugin.root}/session`;
      await $.process.run(["/bin/sh", `${session}/bun.sh`, `${session}/hook.ts`], {
        stdin: JSON.stringify(about),
        timeoutMs: 5000,
      });
    } catch {
      // The page then keeps the number before. The session goes on.
    }
    return result;
  });
};
