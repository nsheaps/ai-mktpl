// Opens a page in a Chrome of its own and watches where it goes.
import { checkAddress } from "./address.ts";
import { Chrome } from "./chrome.ts";
import { type Filter, startFilter } from "./filter.ts";
import { Plain } from "./plain.ts";

export type Waits = {
  /** For one answer of Chrome. */
  answerMs: number;
  /** For the page to load; after that it is taken as it is. */
  loadMs: number;
  /** For what the page still does after loading. */
  settleMs: number;
};
const WAITS: Waits = { answerMs: 15_000, loadMs: 10_000, settleMs: 1000 };

const INTERRUPTED = "Interrupted. Nothing was shown.";
const ELSEWHERE = "The page leads to an address that isn't shown: it may have a code or key in it.";

/** Every request of a page goes through the filter, or fails. */
const optionsFor = (filter: Filter) => [
  `--proxy-server=http://127.0.0.1:${filter.port}`,
  "--proxy-bypass-list=<-loopback>",
  // Not `--force-webrtc-…`, which Chrome ignores without a word: chrome_command_line_pref_store.cc
  "--webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--disable-quic",
  "--disable-component-update",
];

export class Page {
  private refused = false;
  private status = 0;
  private readonly loaded = Promise.withResolvers<void>();

  private constructor(
    private readonly chrome: Chrome,
    private readonly filter: Filter,
    private readonly tab: string,
    private readonly frame: string,
    private readonly waits: Waits,
  ) {}

  static async open(
    program: string,
    url: URL,
    signal: AbortSignal,
    options: string[],
    waits: Waits = WAITS,
  ): Promise<Page> {
    if (signal.aborted) throw new Plain(INTERRUPTED);
    const filter = await startFilter(url);
    let chrome: Chrome | undefined;
    const { promise: interrupted, reject } = Promise.withResolvers<never>();
    interrupted.catch(() => {}); // It may come before anybody waits for it.
    const stop = () => reject(new Plain(INTERRUPTED));
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    try {
      if (signal.aborted) throw new Plain(INTERRUPTED); // During the lookup for the filter.
      chrome = await Chrome.start(
        program,
        [...options, ...optionsFor(filter), "about:blank"],
        waits.answerMs,
      );
      return await Promise.race([Page.lead(chrome, filter, url, waits), interrupted]);
    } catch (error) {
      await chrome?.close();
      filter.close();
      if (error instanceof Plain) throw error;
      throw new Plain("Chrome couldn't open the page.");
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  private static async lead(chrome: Chrome, filter: Filter, url: URL, waits: Waits): Promise<Page> {
    const { targetInfos } = await chrome.ask("Target.getTargets");
    const target = (targetInfos as { type: string; targetId: string }[]).find(
      ({ type }) => type === "page",
    );
    const attached = await chrome.ask("Target.attachToTarget", {
      targetId: target?.targetId,
      flatten: true,
    });
    const tab = attached.sessionId as string;
    await chrome.ask("Browser.setDownloadBehavior", { behavior: "deny" });
    const { frameTree } = await chrome.ask("Page.getFrameTree", {}, tab);
    const frame = (frameTree as { frame: { id: string } }).frame.id;
    const page = new Page(chrome, filter, tab, frame, waits);
    chrome.onEvent = (method, params) => page.happened(method, params);
    await page.ask("Page.enable");
    await page.ask("Network.enable");
    await page.ask("Fetch.enable", { patterns: [{ resourceType: "Document" }] });
    await page.go(url);
    return page;
  }

  private ask(method: string, params = {}): Promise<Record<string, unknown>> {
    return this.chrome.ask(method, params, this.tab);
  }

  /** A picture of what is seen, unless the page has gone somewhere that isn't shown. */
  async picture(): Promise<Uint8Array<ArrayBuffer>> {
    const size = { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false };
    await this.ask("Emulation.setDeviceMetricsOverride", size);
    const { data } = await this.ask("Page.captureScreenshot", { format: "png" });
    await this.check(); // After the picture: the page may have gone on just before it.
    return new Uint8Array(Buffer.from(data as string, "base64"));
  }

  async close(): Promise<void> {
    await this.chrome.close();
    this.filter.close();
  }

  private async go(url: URL): Promise<void> {
    const { errorText } = await this.ask("Page.navigate", { url: url.href });
    if (this.refused) throw new Plain(ELSEWHERE, 2);
    if (errorText) throw new Plain("The page can't be reached.");
    await Promise.race([this.loaded.promise, Bun.sleep(this.waits.loadMs)]);
    await Bun.sleep(this.waits.settleMs);
    await this.check();
  }

  /** Fails if the page has gone somewhere that isn't shown. */
  private async check(): Promise<void> {
    // Also has the addresses that a script sets without loading anything.
    const { entries } = await this.ask("Page.getNavigationHistory");
    for (const { url } of entries as { url: string }[]) if (url !== "about:blank") this.look(url);
    if (this.refused) throw new Plain(ELSEWHERE, 2);
    if (this.status >= 400) throw new Plain(`The page answers with error ${this.status}.`);
    // Our own call page, wherever it is published. It has this pair since its first version.
    const expression = `document.title === "Voice call" && !!document.querySelector('meta[name="page-version"]')`;
    const { result } = await this.ask("Runtime.evaluate", { expression, returnByValue: true });
    if ((result as { value?: unknown } | undefined)?.value === true)
      throw new Plain("This is the page of a call. It isn't shown on a device.", 2);
  }

  private look(address: string): boolean {
    try {
      checkAddress(address);
      return true;
    } catch {
      this.refused = true;
      return false;
    }
  }

  private happened(method: string, params: Record<string, any>): void {
    if (method === "Page.loadEventFired") this.loaded.resolve();
    if (method === "Page.javascriptDialogOpening")
      this.tell("Page.handleJavaScriptDialog", { accept: false });
    if (method === "Network.responseReceived" && params.type === "Document")
      if (params.frameId === this.frame) this.status = params.response.status;
    if (method !== "Fetch.requestPaused") return;
    // Each redirect comes by here, too, before Chrome follows it.
    const { requestId, frameId, request } = params;
    if (frameId !== this.frame || this.look(request.url + (request.urlFragment ?? "")))
      this.tell("Fetch.continueRequest", { requestId });
    else this.tell("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
  }

  private tell(method: string, params: object): void {
    void this.ask(method, params).catch(() => {});
  }
}
