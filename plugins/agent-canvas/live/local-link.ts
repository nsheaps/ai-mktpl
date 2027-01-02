// The page's side of `local.ts`: the same few calls as the link of Agent Comms.
import type { PageLink } from "./page.ts";

const AGAIN_MS = 1000;
/** The same as in `local.ts`, which a page can't load. */
const WRONG_CODE = 4001;

type State = Parameters<Parameters<PageLink["onState"]>[0]>[0];

export function localLink(page: string): PageLink {
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ended = false;
  let tell: (state: State, text?: string) => void = () => {};
  let give: (frame: Record<string, unknown>) => void = () => {};

  const open = (code: string) => {
    let joined = false;
    const mine = (socket = new WebSocket(`ws://${location.host}/room`));
    mine.onopen = () => mine.send(JSON.stringify({ v: 1, type: "local.join", page, code }));
    mine.onmessage = ({ data }) => {
      const frame = JSON.parse(String(data)) as Record<string, unknown>;
      if (joined) return give(frame);
      joined = frame.type === "local.joined";
      if (joined) tell("connected");
    };
    mine.onclose = (event) => {
      if (ended) return;
      if (event.code === WRONG_CODE)
        return tell("gone", "This link is no longer valid. Ask your agent for the new one.");
      tell("gone");
      timer = setTimeout(() => open(code), AGAIN_MS);
    };
  };
  return {
    onState: (handler) => void (tell = handler),
    onFrame: (handler) => void (give = handler),
    // Between two connections a browser would throw, and a tap has to do its work all the same.
    send: (frame) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
    },
    connect: async (code) => (tell("connecting"), open(code)),
    close: () => {
      ended = true;
      clearTimeout(timer);
      socket?.close();
    },
  };
}
