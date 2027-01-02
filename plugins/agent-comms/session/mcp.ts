/**
 * The little of the Model Context Protocol that a server with tools needs, over standard input and
 * output. Written out instead of using the SDK, because an installed plugin has no install step for
 * packages. https://modelcontextprotocol.io/specification
 */
export type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: object;
  /** `over`: the program has given up on the call, so nobody gets the answer. */
  run: (args: any, over?: AbortSignal) => Promise<string>;
};

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export async function serve(o: {
  name: string;
  version: string;
  instructions: string;
  tools: Tool[];
  /** Told the name of the program that connects, before it gets anything. What it returns replaces the above. */
  client?: (name: unknown) => { instructions: string; tools: Tool[] } | undefined;
}) {
  const send = (m: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");

  const open = new Map<unknown, AbortController>();

  const answer = async (m: any, over: AbortSignal): Promise<object> => {
    switch (m.method) {
      case "initialize": {
        const asked = m.params?.protocolVersion;
        Object.assign(o, o.client?.(m.params?.clientInfo?.name));
        return {
          protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: o.name, version: o.version },
          instructions: o.instructions,
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return { tools: o.tools.map(({ run, ...t }) => t) };
      case "tools/call": {
        const tool = o.tools.find((t) => t.name === m.params?.name);
        if (!tool) throw { code: -32602, message: "There is no such tool." };
        try {
          return {
            content: [{ type: "text", text: await tool.run(m.params.arguments ?? {}, over) }],
          };
        } catch (e) {
          return { content: [{ type: "text", text: (e as Error).message }], isError: true };
        }
      }
      default:
        throw { code: -32601, message: "Not supported." };
    }
  };

  for await (const line of console) {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    if (m?.method === "notifications/cancelled") open.get(m.params?.requestId)?.abort();
    if (m?.id === undefined || typeof m.method !== "string") continue; // a notification or an answer
    // Not awaited: a reply that waits for the hub must not hold up the other tools.
    const over = new AbortController();
    open.set(m.id, over);
    const reply = (what: object) => {
      open.delete(m.id);
      if (!over.signal.aborted) send({ id: m.id, ...what });
    };
    answer(m, over.signal).then(
      (result) => reply({ result }),
      (error) => reply({ error: { code: error.code ?? -32603, message: error.message } }),
    );
  }
}
