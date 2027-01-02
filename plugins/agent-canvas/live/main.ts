// The public page: finds the program over the link of Agent Comms, from wherever it's opened.
import { createLink } from "../agent-comms/link/browser/index";
import { type PageLink, run } from "./page.ts";

run((page): PageLink => {
  // Tests on one Mac name a meeting point of their own there; on the public page this is never set.
  const brokers =
    location.hostname === "127.0.0.1" ? document.documentElement.dataset.broker : undefined;
  const link = createLink({ page, ...(brokers && { brokers: [brokers], stun: [] }) });
  return {
    onState: (handler) =>
      link.on("state", (state, info) => {
        const known = state === "connected" || state === "quiet" || state === "connecting";
        handler(known ? state : "gone", info?.text);
      }),
    onFrame: (handler) => link.on("frame", handler),
    send: (frame) => void link.send(frame),
    connect: (code) => link.connect(code),
    close: () => void link.close(),
  };
});
