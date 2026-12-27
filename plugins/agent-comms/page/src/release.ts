// When the microphone is really closed on a phone or tablet, not only switched off. While
// a page holds it, Android gives the keyboard's own dictation silence. A computer on battery closes
// it with push to talk, to save power.
//
// The price: the headset changes its mode at each press, and without an open microphone Android gives
// the page no service, so with the screen off replies may stop. Hence the switch.

/** Whether the switch is on at first: open only while the user talks. */
export const RELEASE_AT_FIRST = true;
/** A keyboard's dictation may take the focus for a moment. */
const BACK_MS = 500;

const isField = (target: EventTarget | null) =>
  target instanceof HTMLTextAreaElement ||
  (target instanceof HTMLInputElement && ["text", "search"].includes(target.type));

/** With the switch off, it is closed only while the user is in a text field. */
export function watchWriting(tell: (writing: boolean) => void): void {
  let back: ReturnType<typeof setTimeout> | undefined;
  document.addEventListener("focusin", ({ target }) => {
    if (!isField(target)) return;
    clearTimeout(back);
    tell(true);
  });
  const look = () => {
    clearTimeout(back);
    // Hidden, it might not open again; the field usually still has the focus afterwards.
    back = setTimeout(() => !document.hidden && tell(isField(document.activeElement)), BACK_MS);
  };
  document.addEventListener("focusout", look);
  document.addEventListener("visibilitychange", look);
}

/** Before the first press the browser may allow the sound only because the microphone is open. */
export const hasPressed = () => navigator.userActivation?.hasBeenActive ?? true;

type Battery = EventTarget & { charging: boolean };

/** Only Chrome tells. Elsewhere a computer counts as plugged in. */
export function watchBattery(tell: (onBattery: boolean) => void): void {
  const { getBattery } = navigator as { getBattery?: () => Promise<Battery> };
  void getBattery
    ?.call(navigator)
    .then((battery) => {
      const look = () => tell(!battery.charging);
      battery.addEventListener("chargingchange", look);
      look();
    })
    .catch(() => {});
}
