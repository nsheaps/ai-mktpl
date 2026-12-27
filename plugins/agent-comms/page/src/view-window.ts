// Menu, settings and debug window. The code is never shown here.

import { setSpeed, type Speed } from "./glide.ts";
import type { TranscriptView } from "./view-transcript.ts";
import type { Call } from "./call.ts";
import { closeByPress, focusUnlessWriting, get, make, setText } from "./dom.ts";
import type { Link } from "./frames.ts";
import { isPhone } from "./devices.ts";
import { watchBattery, watchWriting } from "./release.ts";
import { saveSettings, type Settings } from "./storage.ts";
import { DebugView } from "./view-debug.ts";

/** Opens the debug view at a session, by its id. For a press on its circle. */
export let openDebugAt: (session: string) => void = () => {};

export function setUpWindow(
  call: Call,
  settings: Settings,
  nameChanged: () => void,
  link: Link,
  transcript: TranscriptView,
): void {
  const debug = new DebugView(call, link);
  const button = get<HTMLButtonElement>("menu-button");
  const menu = get("menu");
  const window = get<HTMLDialogElement>("window");
  const items = [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")];
  const chat = get("chat-switch");
  const tabs = ["settings", "debug"];

  const drawChat = () => {
    chat.hidden = !call.inCall || !(call.chat || call.canChat);
    setText(get("chat-name"), call.chat ? "Back to voice" : "Chat only");
    setText(get("chat-hint"), call.chat ? "Replies are spoken again" : "No sound, microphone off");
  };
  call.onChange((change) => change === "call" && !menu.hidden && drawChat());
  const openMenu = (open: boolean) => {
    drawChat();
    menu.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) items[0]!.focus();
  };
  const select = (name: string, focus = false) => {
    for (const tab of tabs) {
      const element = get("tab-" + tab);
      element.setAttribute("aria-selected", String(tab === name));
      element.tabIndex = tab === name ? 0 : -1;
      get(tab).hidden = tab !== name;
      if (focus && tab === name) element.focus();
    }
    debug.show(window.open && name === "debug");
  };
  const moves = (event: KeyboardEvent, all: number, now: number) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return undefined;
    event.preventDefault();
    return (now + step + all) % all;
  };

  button.onclick = () => openMenu(menu.hidden);
  menu.onkeydown = (event) => {
    if (event.key === "Escape") {
      openMenu(false);
      button.focus();
    }
    const seen = items.filter((item) => !item.hidden);
    const next = moves(event, seen.length, seen.indexOf(event.target as HTMLElement));
    if (next !== undefined) seen[next]!.focus();
  };
  chat.onclick = () => {
    openMenu(false);
    settings.chat = !call.chat;
    saveSettings(settings);
    call.setChat(settings.chat);
    if (!focusToTalk()) button.focus();
  };
  document.addEventListener("pointerdown", (event) => {
    if (!menu.parentElement!.contains(event.target as Node)) openMenu(false);
  });
  const lookForDevices = setUpDevices(call, window);
  /** Where the focus goes after closing: the circle, if the debug view was opened by it. */
  let back: HTMLElement = button;
  const open = (tab: string, from: HTMLElement = button) => {
    openMenu(false);
    if (!window.open) {
      back = from;
      window.showModal();
      lookForDevices();
    }
    select(tab);
  };
  for (const item of items) if (item !== chat) item.onclick = () => open(item.dataset.tab!);
  tabs.forEach((tab, i) => {
    get("tab-" + tab).onclick = () => select(tab);
    get("tab-" + tab).onkeydown = (event) => {
      const next = moves(event, tabs.length, i);
      if (next !== undefined) select(tabs[next]!, true);
    };
  });
  closeByPress(window);
  window.onclose = () => {
    // It comes late: the window may be open again by now, or even closed again. Then it comes twice.
    if (window.open) return;
    debug.show(false);
    if (!focusToTalk()) focusUnlessWriting(back.isConnected ? back : button);
  };

  function focusToTalk(): boolean {
    if (!call.inCall || !call.push) return false;
    focusUnlessWriting(get("hold"));
    return true;
  }

  const name = get<HTMLInputElement>("settings-name");
  const push = get<HTMLInputElement>("push");
  const update = get<HTMLInputElement>("update-switch");
  name.value = settings.name;
  const mode = get<HTMLInputElement>("mode-switch");
  push.checked = mode.checked = settings.push;
  update.checked = settings.update;
  name.oninput = () => {
    settings.name = name.value.trim();
    saveSettings(settings);
    nameChanged();
  };
  for (const one of [push, mode])
    one.onchange = () => {
      settings.push = push.checked = mode.checked = one.checked;
      saveSettings(settings);
      call.setPush(settings.push);
      if (one === mode) focusToTalk(); // The space bar is for talking now, not for this switch.
    };
  const sounds = get<HTMLInputElement>("sounds");
  sounds.checked = call.sounds = settings.sounds;
  sounds.onchange = () => {
    settings.sounds = call.sounds = sounds.checked;
    saveSettings(settings);
  };
  const background = get<HTMLInputElement>("background");
  background.checked = settings.background;
  const place = background.parentElement!; // Other devices don't need it.
  place.hidden = (place.nextElementSibling as HTMLElement).hidden = !isPhone();
  background.onchange = () => {
    settings.background = background.checked;
    saveSettings(settings);
  };
  const release = get<HTMLInputElement>("release");
  release.checked = settings.release;
  const about = release.parentElement!;
  const hint = about.nextElementSibling as HTMLElement;
  if (!isPhone())
    hint.textContent =
      "Counts with push to talk while the computer runs on battery, and is meant to save power. " +
      'After pressing, speak when "Wait…" is gone. If the browser asks for the microphone each time, ' +
      "allow it permanently. If a Bluetooth headset cuts off replies, switch this off.";
  const offer = (counts: boolean) => (about.hidden = hint.hidden = !counts);
  offer(isPhone());
  watchBattery((onBattery) => {
    offer(isPhone() || onBattery);
    call.sound.setBattery(onBattery);
  });
  call.sound.setRelease(settings.release);
  watchWriting((writing) => call.sound.setWriting(writing));
  release.onchange = () => {
    settings.release = release.checked;
    saveSettings(settings);
    call.sound.setRelease(settings.release);
  };
  const unheard = get<HTMLInputElement>("unheard");
  unheard.checked = settings.unheard;
  call.setUnheard(settings.unheard);
  unheard.onchange = () => {
    settings.unheard = unheard.checked;
    saveSettings(settings);
    call.setUnheard(settings.unheard);
  };
  const words = get<HTMLInputElement>("words");
  words.checked = settings.words;
  transcript.showWords(settings.words);
  words.onchange = () => {
    settings.words = words.checked;
    saveSettings(settings);
    transcript.showWords(settings.words);
  };
  const motion = get<HTMLSelectElement>("motion");
  motion.value = settings.motion;
  setSpeed(settings.motion);
  motion.onchange = () => {
    settings.motion = motion.value as Speed;
    saveSettings(settings);
    setSpeed(settings.motion);
  };
  update.onchange = () => {
    settings.update = update.checked;
    saveSettings(settings);
  };

  openDebugAt = (session) => {
    const { activeElement } = document;
    // Safari gives a pressed button no focus; then it is the body, and the menu's button counts.
    const pressed = activeElement instanceof HTMLElement && activeElement !== document.body;
    open("debug", pressed ? activeElement : button);
    debug.goTo(session);
  };
}

/** Microphone and loudspeaker. The names are there once the microphone is allowed. */
function setUpDevices(call: Call, window: HTMLDialogElement): () => void {
  const { sound } = call;
  const microphone = get<HTMLSelectElement>("choose-microphone");
  const speaker = get<HTMLSelectElement>("choose-speaker");
  const fill = (select: HTMLSelectElement, devices: MediaDeviceInfo[], chosen = "") => {
    const options = [{ deviceId: "", label: "Automatic" }, ...devices];
    // An open list would close if it were built again.
    const key = JSON.stringify([options.map((one) => [one.deviceId, one.label]), chosen]);
    if (select.dataset.key === key) return;
    select.dataset.key = key;
    select.replaceChildren(
      ...options.map(({ deviceId, label }) => {
        const option = make("option", { text: label });
        option.value = deviceId;
        return option;
      }),
    );
    // One that isn't connected isn't in the list; then the page decides.
    select.value = devices.some((one) => one.deviceId === chosen) ? chosen : "";
  };
  const draw = () => {
    if (!window.open) return;
    fill(microphone, sound.microphones, sound.chosen.microphone);
    fill(speaker, sound.speakers, sound.chosen.speaker);
    speaker.parentElement!.hidden = sound.speakers.length === 0;
    get("same-device").hidden = !isPhone() || sound.speakers.length > 0;
  };
  microphone.onchange = () => sound.chooseMicrophone(microphone.value);
  speaker.onchange = () => sound.chooseSpeaker(speaker.value);
  // The list also changes while the window is open.
  call.onChange((change) => change === "call" && draw());
  return () => void sound.look().then(draw);
}
