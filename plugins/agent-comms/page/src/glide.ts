// The chat glides to its end after the user's own typed message. How fast the page moves
// is one value for all of it, in the style: `data-ds-motion` on <html>.

export const SPEEDS = ["slowest", "slower", "normal", "faster", "fastest"] as const;
export type Speed = (typeof SPEEDS)[number];

export const isSpeed = (value: unknown): value is Speed => SPEEDS.includes(value as Speed);

export function setSpeed(speed: Speed): void {
  document.documentElement.dataset.dsMotion = speed;
}

/** Zero if the device asks for less motion. */
function scrollMs(): number {
  const style = getComputedStyle(document.documentElement);
  const number = (name: string) => {
    const value = parseFloat(style.getPropertyValue(name));
    return Number.isFinite(value) ? value : 1; // Not `||`: zero means that nothing moves.
  };
  return number("--ds-motion-scale") * number("--ds-duration-scroll") * 1_000;
}

/** Slow at both ends. */
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);

const SCROLL_KEYS = ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "];

/** Moves a box to its end, wherever that is by then. The user's own scrolling ends it at once, also
 *  what comes without an event: from a screen reader, or from marking text beyond the edge. */
export class Glide {
  private frame = 0;

  constructor(
    private box: HTMLElement,
    private done: (byUser: boolean) => void,
  ) {
    const user = () => this.running && this.end(true);
    for (const one of ["wheel", "touchstart"])
      box.addEventListener(one, user, { passive: true, capture: true });
    // On the scrollbar, not on something in the box.
    box.addEventListener("pointerdown", ({ target }) => target === box && user());
    box.addEventListener("keydown", ({ key }) => SCROLL_KEYS.includes(key) && user());
  }

  get running(): boolean {
    return this.frame !== 0;
  }

  /** From where it is now, also in the middle of another one. */
  start(): void {
    cancelAnimationFrame(this.frame);
    const ms = scrollMs();
    if (ms <= 0) return this.end(false);
    const from = this.box.scrollTop;
    const began = performance.now();
    let place = from;
    const step = () => {
      const share = (performance.now() - began) / ms;
      const end = this.box.scrollHeight - this.box.clientHeight;
      // Less to scroll also moves it, but that isn't the user.
      if (place <= end && Math.abs(this.box.scrollTop - place) > 1) return this.end(true);
      if (share >= 1) return this.end(false);
      this.box.scrollTop = from + (end - from) * ease(share);
      place = this.box.scrollTop; // The browser may have rounded it.
      this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }

  stop(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private end(byUser: boolean): void {
    this.stop();
    this.done(byUser);
  }
}
