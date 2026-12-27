// Keeps the screen of a phone on during a call. Without it the phone locks and the call may stop.

export function keepScreenOn(inCall: () => boolean): () => void {
  let lock: WakeLockSentinel | undefined;
  let asking = false;

  async function look(): Promise<void> {
    if (!inCall()) {
      const old = lock;
      lock = undefined;
      await old?.release().catch(() => {});
      return;
    }
    // The browser takes it away when the tab is hidden.
    if (asking || (lock && !lock.released) || document.visibilityState !== "visible") return;
    asking = true;
    try {
      lock = await navigator.wakeLock?.request("screen");
    } catch {
      // Not allowed or low battery: the call goes on without it.
    } finally {
      asking = false;
    }
    if (!inCall()) await look();
  }

  document.addEventListener("visibilitychange", () => void look());
  return () => void look();
}
