// The one function that begins the page.

import { Call, NO_NAME } from "./call.ts";
import { Colors } from "./colors.ts";
import { isPhone } from "./devices.ts";
import { get, GLIDE_MS, onTap, setText, small } from "./dom.ts";
import { watchForNewAddress } from "./forward.ts";
import type { Link } from "./frames.ts";
import {
  began,
  codeFromAddress,
  isOwnCode,
  nameFromAddress,
  type StartValues,
} from "./handover.ts";
import { keepAboveKeyboard } from "./keyboard.ts";
import { oldSettings } from "./old-page.ts";
import { AWAKE_MS } from "./keep-awake.ts";
import { PROBLEM, takenBy, TASK } from "./notices.ts";
import { otherTabs } from "./other-tabs.ts";
import { keepScreenOn } from "./screen.ts";
import {
  dropArrival,
  loadArrival,
  loadColors,
  loadDraft,
  loadSettings,
  saveArrival,
  saveColors,
  saveDesktopHint,
  saveResume,
  saveSettings,
  wantsDesktopHint,
} from "./storage.ts";
import { keepForm, TIMING, watchForUpdates, type Timing } from "./update.ts";
import { isEasyToGuess, isTooShort } from "./weak-code.ts";
import { isOwnAddress, showCode, showTask, taskInHash, TaskSteps } from "./view-address.ts";
import { PeopleView } from "./view-people.ts";
import { TasksView } from "./view-tasks.ts";
import { TranscriptView } from "./view-transcript.ts";
import { TypingView } from "./view-typing.ts";
import { setUpWindow } from "./view-window.ts";

const EASY_CODE = "This code is easy to guess. Use a new one next time.";

/** With `values` the page joins at once, without a press. */
export function begin(link: Link, values?: StartValues, timing?: Timing): void {
  began();
  const settings = loadSettings(oldSettings());
  const code = get<HTMLInputElement>("code");
  const name = get<HTMLInputElement>("name");
  const warning = get("from-link");
  const call = new Call(link, showCode);
  const colors = new Colors(loadColors(), saveColors);
  const people = new PeopleView(call, colors);
  const tasks = new TasksView(call);
  const transcript = new TranscriptView(call, colors, (id, link) => tasks.show(id, link));
  const steps = new TaskSteps(tasks);
  tasks.onOpened = (id) => steps.opened(id);
  tasks.onClosed = () => steps.closed();
  const typing = new TypingView(call, () => transcript.toEnd());
  const screen = keepScreenOn(() => call.inCall);
  keepAboveKeyboard();
  let view: "form" | "taken" | "call" = "form";
  let joined = "";
  let phase = call.phase;

  setUpWindow(call, settings, () => (name.value = settings.name), link, transcript);

  /** The task of the link this page was opened with, until it can be shown. */
  let wanted = "";
  const askOthers = otherTabs((id) => {
    if (!call.inCall) return undefined;
    wanted = id;
    draw();
    return tasks.titleOf(id);
  });
  function want(id: string): void {
    wanted = id;
    setText(get("task-asked"), id ? TASK.later : "");
    if (!id) return;
    askOthers(id, (title) => {
      if (wanted !== id || call.inCall) return;
      wanted = "";
      showTask("");
      setText(get("task-asked"), title ? TASK.elsewhere + title : TASK.unknownElsewhere);
    });
  }

  let hiddenAt = Date.now();
  let awake: ReturnType<typeof setTimeout> | undefined;
  /** Until then the page was in front, or the user has said something since. */
  function keepAwake(): void {
    clearTimeout(awake);
    const left = Math.max(hiddenAt, call.transcript.userAt) + AWAKE_MS - Date.now();
    const wanted = settings.background && call.inCall && !call.chat;
    const on = document.hidden && isPhone() && wanted && left > 0;
    call.sound.keepAwake(on);
    if (on) awake = setTimeout(keepAwake, left);
  }

  /** The focus may have scrolled it away on a low screen. */
  function showProblem(): void {
    for (const id of ["come-back", "problem"]) get(id).scrollIntoView({ block: "nearest" });
  }

  function draw(): void {
    keepAwake();
    const { taken } = call;
    get("join").hidden = call.inCall;
    get("taken").hidden = !taken;
    // Without a connection or a session nobody knows who has the place now.
    const isKnown = call.phase === "joining" && !call.noCall;
    if (taken) setText(get("taken-by"), isKnown ? takenBy(taken.who) : "");
    get("instead").hidden = !taken?.mayTake;
    const inside = call.inCall && !taken;
    // If the call has ended without the user, what was said stays beside the form.
    const after = !inside && !call.transcript.isEmpty;
    get("call").hidden = !inside && !after;
    get("side").hidden = get("typing").hidden = !inside;
    get("join").parentElement!.classList.toggle("after", after);
    setText(get("problem"), call.inCall ? "" : call.problem);
    get("come-back").hidden = call.inCall || !call.isOut;
    get("unsent").hidden = call.inCall || !call.unsent.any;
    const before = view;
    view = inside ? "call" : taken ? "taken" : "form";
    const isNew = view !== before;
    if (isNew) screen();
    if (isNew && view === "form") {
      tasks.clear();
      code.focus();
      showProblem();
    }
    if (isNew && view === "taken") get("taken").focus();
    const toTalk = isNew && inside && call.push;
    if (phase !== call.phase) {
      phase = call.phase;
      tasks.draw();
    }
    people.draw();
    typing.draw();
    transcript.drawTaskLinks();
    if (wanted && call.phase === "in") {
      const id = wanted;
      want("");
      tasks.show(id);
    }
    if (toTalk) get("hold").focus(); // For the space bar.
  }

  call.onChange((change) => {
    if (change === "call" || change === "mic") draw();
    else if (change === "transcript") transcript.draw();
    else if (change === "live") {
      transcript.drawLive();
      keepAwake();
    } else if (change === "tasks") {
      tasks.changed();
      transcript.drawTaskLinks();
    } else {
      people.drawLevels();
      typing.drawStop();
    }
  });

  function join(start: StartValues & { instead?: boolean }, back: boolean): void {
    if (!back) colors.clear();
    warning.hidden = true;
    people.setName(start.name);
    joined = start.code;
    call.join({ ...start, push: settings.push, chat: settings.chat, back });
  }

  // Something may have been typed before the page was ready; that stays.
  const linked = codeFromAddress();
  const arrival = loadArrival();
  if (arrival.own) saveArrival({ ...arrival, own: false }); // Not for another link in this tab.
  if ((arrival.own || isOwnCode()) && linked) {
    const task = taskInHash(location.hash);
    showCode(linked);
    if (task) showTask(task);
  }
  warning.hidden = Boolean(code.value) || !linked || isOwnAddress();
  code.value ||= values?.code ?? linked;
  name.value ||= values?.name || settings.name || nameFromAddress();
  /** The code in the field was typed. After hanging up the cursor stands there by itself. */
  let codeByHand = false;
  const warnOfCode = () => setText(get("easy-code"), isEasyToGuess(code.value) ? EASY_CODE : "");
  warnOfCode();
  code.addEventListener("input", () => {
    codeByHand = true;
    warning.hidden = true;
    warnOfCode();
  });
  get("join").onsubmit = (event) => {
    event.preventDefault();
    if (isTooShort(code.value)) {
      setText(get("problem"), "The code needs at least 12 letters and digits.");
      code.focus();
      showProblem();
      return;
    }
    settings.name = name.value.trim();
    settings.chat = (event as SubmitEvent).submitter?.id === "join-chat"; // Enter means "Call".
    saveSettings(settings);
    get<HTMLInputElement>("settings-name").value = settings.name;
    codeByHand = false;
    const { muted } = loadArrival(); // Whoever was muted before the page went here still is.
    dropArrival();
    join({ code: code.value.trim(), name: settings.name || NO_NAME, muted }, false);
  };
  // With the code and the name it was refused for, whatever is in the fields by now.
  get("come-back").onclick = () =>
    join({ code: joined, name: people.nameNow, muted: false, instead: true }, false);
  get("instead").onclick = () => call.takeOver();
  get("cancel").onclick = () => void call.hangUp();
  // Pressed before this, it would do nothing.
  const canConnect = typeof RTCPeerConnection === "function";
  if (!canConnect) call.problem = PROBLEM.unable;
  for (const button of get("join").querySelectorAll<HTMLButtonElement>("[type=submit]"))
    button.disabled = !canConnect;
  get("unsent").querySelector("button")!.onclick = () => {
    call.unsent.delete();
    code.focus(); // The button is gone, and the focus would be nowhere.
  };
  get("hang-up").onclick = () => void call.hangUp();

  watchForTheUser(call);
  hintAtDesktopMode();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) hiddenAt = Date.now();
    keepAwake();
    if (!document.hidden) call.inFront();
  });

  // The part behind the "#" changes, or somebody goes back. The page stays in its call, and the
  // address says so again. In the form the address counts: it's another link.
  const addressChanged = () => {
    const task = taskInHash(location.hash);
    if (call.inCall) {
      showCode(joined);
      return task ? steps.followed(task) : steps.moved();
    }
    if (task && task !== wanted) want(task);
    const other = codeFromAddress();
    if (!other || other === code.value) return;
    code.value = other;
    warning.hidden = isOwnAddress();
    warnOfCode();
  };
  addEventListener("hashchange", addressChanged);
  addEventListener("popstate", addressChanged);

  // A reload by hand comes back as well. `leaving` keeps it from being done twice.
  let leaving = false;
  const leave = async () => {
    if (leaving || !call.inCall) return;
    leaving = true;
    const { hushed: quiet, hasBeenIn, pressedAt, mutedByWait, asks } = call;
    saveResume({
      at: Date.now(),
      muted: call.muted && (hasBeenIn || !mutedByWait), // While it waits, the time decides again.
      name: people.nameNow,
      quiet,
      first: hasBeenIn ? undefined : pressedAt,
      asks,
    });
    await call.leaveForReload();
  };
  addEventListener("pagehide", () => void leave());
  // By hand there is no time for it: the page is gone before a tone could end.
  const leaveWithTone = async () => {
    const { phase, hasTones, sound } = call;
    if (phase === "in" && hasTones) await sound.farewell();
    await leave();
  };
  addEventListener("pageshow", (event) => event.persisted && location.reload());

  watchForUpdates(
    {
      allowed: () => settings.update,
      lastSpeech: () =>
        call.live.size > 0 || call.held || call.sound.isPlaying ? Date.now() : call.lastSpeech,
      halfWritten: () =>
        tasks.halfWritten ||
        typing.halfWritten ||
        call.anyUnconfirmed ||
        (!call.inCall && call.unsent.any) || // A reload would lose it.
        (!call.inCall && codeByHand && code.value !== "" && document.activeElement === code),
      isOutside: () => call.phase !== "in",
      settled: (before) => call.settled(before),
      mayBeSpeaking: () => call.mayBeSpeaking,
      hubHasAll: () => call.hubHasAll(),
      reload: () => void leaveWithTone().finally(() => location.reload()),
    },
    timing,
  );
  watchForNewAddress(
    {
      inCall: () => call.inCall,
      isQuiet: () =>
        call.live.size === 0 &&
        !call.held &&
        !call.sound.isPlaying &&
        Date.now() - call.lastSpeech >= (timing ?? TIMING).quiet,
      // The browser keeps it for the new address, unless its storage is blocked.
      textStays: () => typing.halfWritten && !loadDraft(),
      soundStays: () => call.unsent.any,
      hubHasAll: () => call.hubHasAll(),
      leave: async () => {
        const { inCall } = call;
        const own = get("from-link").hidden && code.value.trim() !== "";
        const muted = call.muted && (call.hasBeenIn || !call.mutedByWait);
        if (!inCall) keepForm();
        saveArrival({ muted: inCall ? muted : loadArrival().muted, own });
        await leaveWithTone().catch(() => {});
      },
    },
    timing ?? TIMING,
  );

  draw();
  want(taskInHash(location.hash));
  if (values && canConnect)
    join({ ...values, name: values.name || NO_NAME }, values.first === undefined);
  get("not-started").remove(); // At the very end: whatever fails before it leaves the sentence.
}

/** Besides characters. Tab is not among them, because it leads to the button for muting. Nor are
    Escape, volume, brightness, media and function keys. */
const KEYS = ["Enter", "Backspace", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];

/** Whether a key does something on the page. Locking the Mac with Control-Command-Q doesn't. */
function counts({ key, ctrlKey, metaKey, altKey }: KeyboardEvent): boolean {
  if (ctrlKey || metaKey || altKey) return false;
  return [...key].length === 1 || KEYS.includes(key);
}

/** Tells the call of a real press or key. What somebody does before going to sleep doesn't count:
    joining, muting, hanging up, scrolling by mouse or finger, locking the Mac. Nor does moving the
    mouse, or a tab becoming visible. */
function watchForTheUser(call: Call): void {
  const press = (event: Event) => {
    if (!event.isTrusted) return;
    if (event instanceof KeyboardEvent && !counts(event)) return;
    const target = event.target as Element | null;
    // A switch gives `input` as well. Whether it counts is decided at its click.
    if (event.type === "input" && target?.matches("[type=checkbox]")) return;
    const presses =
      ["click", "touchend"].includes(event.type) ||
      ["Enter", " "].includes((event as KeyboardEvent).key);
    if (presses && target?.closest?.("#join, #taken, #hang-up")) return;
    // Unmuting does count, and so does changing to the open microphone.
    if (presses && target?.closest?.("#mute") && !call.muted) return;
    if (presses && target?.closest?.("#mode") && !call.push) return;
    call.userIsHere();
  };
  // A touch that scrolls gives no click and is no tap.
  // Nor is one that only stops the chat while it still glides, even if a click comes. If in doubt it
  // stays quiet.
  let scrolledAt = -Infinity;
  let stops = false;
  const click = (event: MouseEvent) => {
    const touch = (event as PointerEvent).pointerType === "touch";
    if (stops && touch && (event.target as Element).closest("#transcript")) return;
    press(event);
  };
  document.addEventListener("click", click, { capture: true });
  const quietly = { capture: true, passive: true };
  document.addEventListener("scroll", () => void (scrolledAt = performance.now()), quietly);
  document.addEventListener(
    "touchstart",
    () => void (stops = performance.now() - scrolledAt < GLIDE_MS),
    quietly,
  );
  onTap((event) => stops || press(event));
  document.addEventListener("keydown", press, { capture: true });
  // Characters that need Option or AltGr, and input methods.
  document.addEventListener("input", press, { capture: true });
  get("hold").addEventListener("pointerdown", press);
}

/** A phone's browser can show pages as on a computer; then the page is wide and everything small. */
function hintAtDesktopMode(): void {
  const hint = get("desktop-mode");
  const isSmallScreen = Math.min(screen.width, screen.height) <= 500;
  const draw = () =>
    (hint.hidden = !isPhone() || !isSmallScreen || small().matches || !wantsDesktopHint());
  hint.querySelector("button")!.onclick = () => {
    saveDesktopHint();
    hint.hidden = true;
  };
  small().addEventListener("change", draw);
  draw();
}
