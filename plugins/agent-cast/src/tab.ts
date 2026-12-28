// Mirrors one page that a program on this Mac serves to one device, from a Chrome of its own.
// Only for our own pages: there is no filter between this page and the network.
// Chrome's commands for it are experimental: chromedevtools.github.io/devtools-protocol/tot/Cast
import { Chrome } from "./chrome.ts";
import { Plain } from "./plain.ts";

type Sink = { name: string; session?: string };
type Start = {
  program: string;
  /** The device, as Chrome names it. */
  name: string;
  signal: AbortSignal;
  /** For Chrome to find the device. */
  findMs: number;
  /** Asked last, just before the page goes to the device. Fails if the device isn't free any more. */
  ready(): Promise<void>;
};

const OPTIONS = [
  "--window-size=1280,752",
  "--disable-component-update",
  // The page goes on while another window is in front of it.
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
];

export class Tab {
  private readonly ending = Promise.withResolvers<string>();
  /** Says why it is over: its window was closed, or the device shows something else. */
  readonly over = this.ending.promise;
  private readonly found = Promise.withResolvers<void>();
  private sinks: Sink[] = [];
  private started = false;
  private shows = false;

  private constructor(
    private readonly chrome: Chrome,
    private readonly name: string,
  ) {
    void chrome.ended.then(() => this.ending.resolve("Its Chrome window was closed."));
    chrome.onEvent = (method, params) => {
      if (method === "Target.detachedFromTarget" || method === "Inspector.targetCrashed")
        this.ending.resolve("Its Chrome window was closed.");
      if (method !== "Cast.sinksUpdated") return;
      this.sinks = params.sinks as Sink[];
      this.look();
    };
  }

  static async start(how: Start, url: URL): Promise<Tab> {
    const chrome = await Chrome.start(how.program, [...OPTIONS, `--app=${url.href}`], 15_000);
    const tab = new Tab(chrome, how.name);
    try {
      await tab.begin(how, url);
      return tab;
    } catch (error) {
      await chrome.close();
      if (error instanceof Plain) throw error;
      throw new Plain(`Chrome couldn't mirror the page to "${how.name}".`);
    }
  }

  /** Chrome ends the mirroring with itself. */
  async close(): Promise<void> {
    await this.chrome.close();
  }

  private async begin({ signal, findMs, ready }: Start, url: URL): Promise<void> {
    const { promise: aborted, resolve: abort } = Promise.withResolvers<void>();
    signal.addEventListener("abort", () => abort(), { once: true });
    const goingOn = () => {
      if (signal.aborted) throw new Plain("Interrupted. Nothing was shown.", 2);
    };
    goingOn();
    const session = await this.attach(url);
    await this.chrome.ask("Cast.enable", {}, session);
    const closed = this.over.then((why) => {
      throw new Plain(`${why} Nothing was shown.`, 2);
    });
    closed.catch(() => {}); // It may also happen later, and then it is no error.
    await Promise.race([this.found.promise, closed, aborted, Bun.sleep(findMs)]);
    goingOn();
    await ready();
    goingOn();
    // Chrome knows devices only by name and would take the first.
    const fits = this.sinks.filter(({ name }) => name === this.name).length;
    if (fits === 0)
      throw new Plain(
        `Chrome doesn't find "${this.name}", although this program does. macOS probably keeps Chrome out of the local network. Only the user can allow it: System Settings, Privacy & Security, Local Network, Google Chrome. If Chrome isn't listed there, look for the app from which this was started. Nothing was done.`,
        2,
      );
    if (fits > 1)
      throw new Plain(`Chrome finds ${fits} devices called "${this.name}". Nothing was done.`, 2);
    await this.chrome.ask("Cast.startTabMirroring", { sinkName: this.name }, session);
    this.started = true;
    this.look();
  }

  private async attach(url: URL): Promise<string> {
    for (let tries = 0; tries < 50; tries++) {
      const { targetInfos } = await this.chrome.ask("Target.getTargets");
      const pages = targetInfos as { targetId: string; type: string; url: string }[];
      const page = pages.find((one) => one.type === "page" && one.url === url.href);
      if (page) {
        const { targetId } = page;
        const answer = await this.chrome.ask("Target.attachToTarget", { targetId, flatten: true });
        return answer.sessionId as string;
      }
      await Bun.sleep(200);
    }
    throw new Plain("Chrome didn't open the page.");
  }

  private look(): void {
    const sink = this.sinks.find(({ name }) => name === this.name);
    if (sink) this.found.resolve();
    if (!this.started) return; // Until then, a session is somebody else's.
    if (sink?.session) this.shows = true;
    else if (this.shows) this.ending.resolve(`"${this.name}" no longer shows the page.`);
  }
}
