// The keyboard of a phone lies over the page in Safari, and the page doesn't get smaller by itself.
// So its height follows what can be seen, and the text field and the buttons stay above the keyboard.

/** With less height than this, the line at the top makes room for the chat. */
const LOW_PX = 256;
/** Less than this is the browser's own bar coming and going. */
const KEYBOARD_PX = 100;

/** Brings the field in a window that has the focus into sight as a whole, with its button. */
function showField(): void {
  const field = document.activeElement;
  if (field?.closest("dialog"))
    (field.closest(".box") ?? field).scrollIntoView({ block: "nearest" });
}

export function keepAboveKeyboard(): void {
  // The browser itself only brings the line with the cursor into sight.
  document.addEventListener("keyup", (event) => {
    if (event.key === "Tab") showField();
  });
  const seen = window.visualViewport;
  if (!seen) return;
  const root = document.documentElement;
  const fit = () => {
    if (seen.scale > 1.01) return; // The user has zoomed in.
    root.classList.toggle("low", seen.height < LOW_PX);
    const open = root.clientHeight - seen.height >= KEYBOARD_PX;
    root.classList.toggle("keyboard", open);
    if (!open) return root.style.removeProperty("--seen");
    root.style.setProperty("--seen", `${seen.height}px`);
    scrollTo(0, 0); // Safari has moved the page up to show the field.
    showField();
  };
  fit();
  seen.addEventListener("resize", fit);
  seen.addEventListener("scroll", fit);
}
