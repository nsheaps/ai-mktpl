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
  run: (args: any) => Promise<string>;
};

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export async function serve(o: {
  name: string;
  version: string;
  instructions: string;
  tools: Tool[];
}) {
  const send = (m: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  const list = o.tools.map(({ run, ...t }) => t);

  const answer = async (m: any): Promise<object> => {
    switch (m.method) {
      case "initialize": {
        const asked = m.params?.protocolVersion;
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
        return { tools: list };
      case "tools/call": {
        const tool = o.tools.find((t) => t.name === m.params?.name);
        if (!tool) throw { code: -32602, message: "There is no such tool." };
        try {
          return { content: [{ type: "text", text: await tool.run(m.params.arguments ?? {}) }] };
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
    if (m?.id === undefined || typeof m.method !== "string") continue; // a notification or an answer
    // Not awaited: a reply that waits for the hub must not hold up the other tools.
    answer(m).then(
      (result) => send({ id: m.id, result }),
      (error) => send({ id: m.id, error: { code: error.code ?? -32603, message: error.message } }),
    );
  }
}
