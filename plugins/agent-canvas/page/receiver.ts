// The page as a receiver on a Cast device: messages from and to the Mac that has started it.
import { type FromPage, NAMESPACE, type ToPage } from "../src/messages.ts";

/** Google allows it only from its own address. Loaded on a Cast device and nowhere else. */
const SCRIPT = "https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js";

type Context = {
  addCustomMessageListener(
    namespace: string,
    listener: (event: { senderId: string; data: unknown }) => void,
  ): void;
  sendCustomMessage(namespace: string, sender: string | undefined, data: object): void;
  addEventListener(type: string, listener: () => void): void;
  start(options: object): void;
};
type Framework = {
  CastReceiverContext: { getInstance(): Context };
  system: { EventType: { READY: string }; MessageType: { JSON: string } };
};

/** Cast devices name themselves so. */
export const isCastDevice = () => /\bCrKey\b/.test(navigator.userAgent);

async function load(): Promise<Framework> {
  const script = document.createElement("script");
  script.src = SCRIPT;
  await new Promise<void>((done, failed) => {
    script.onload = () => done();
    script.onerror = () => failed(new Error("Google's script didn't load"));
    document.head.append(script);
  });
  const { cast } = globalThis as { cast?: { framework?: Framework } };
  if (!cast?.framework) throw new Error("Google's script has another form than expected");
  return cast.framework;
}

export async function startReceiver(events: {
  ready: () => void;
  message: (message: ToPage) => void;
}): Promise<(message: FromPage) => void> {
  const framework = await load();
  const context = framework.CastReceiverContext.getInstance();
  /** Whoever has given us the code. Nobody else hears anything or can give another. */
  let mac: string | undefined;
  context.addCustomMessageListener(NAMESPACE, ({ senderId, data }) => {
    const message = (typeof data === "string" ? JSON.parse(data) : data) as ToPage;
    if (message?.v !== 1) return;
    if (message.type === "canvas.room") mac ??= senderId;
    if (senderId === mac) events.message(message);
  });
  context.addEventListener(framework.system.EventType.READY, events.ready);
  context.start({
    customNamespaces: { [NAMESPACE]: framework.system.MessageType.JSON },
    // Nothing is played here, and the device would close the page for that.
    disableIdleTimeout: true,
    skipPlayersLoad: true,
    statusText: "Agent Canvas",
  });
  return (message) => {
    if (mac !== undefined) context.sendCustomMessage(NAMESPACE, mac, message);
  };
}
