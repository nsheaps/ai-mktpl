// Everything the page says about itself, in one place. No button moves under the finger, whichever
// text is shown.

import type { Call } from "./call.ts";

/** What a session is called as long as the page doesn't know its name. */
export const SESSION = "Claude";

/** The line at the top. `Claude` becomes the session's name. */
export const STATUS = {
  hubGone: "The program on the Mac is restarting.",
  looking: "Looking for Claude",
  meeting: "Going to the meeting point, where this page finds the Mac…",
  /** After the other sentence. */
  networkBlocked:
    " This browser doesn't let the page reach devices in your network. Allow \"Local network\" for it next to the page's address.",
  notReached: "Can't reach the meeting point. Check the internet connection. Still trying…",
  nobodyAnswers:
    "Nobody has answered for this code yet. Is the code right, and is the session running? Still looking…",
  noDirectWay:
    "Claude is there, but the two networks allow no direct connection. Still trying. Another network may work, such as Wi-Fi instead of mobile.",
  notYet: "No direct connection yet. This network may not allow it. Still trying…",
  /** The Mac has answered, and the direct connection isn't open yet. */
  connecting: "The Mac has answered. Connecting…",
  joining: "Connecting…",
  /** The connection is open, but nothing comes back. */
  noAnswer: "The Mac is connected but hasn't let this page in yet. Still trying…",
  taken: "Waiting for the place in the call",
  lost: "The connection to Claude was lost. Trying again.",
  refused: "The Mac refused the connection.",
  stillTrying: " Still trying…",
  faltering: "The connection is faltering…",
  cannotAnswer: "The session can't answer right now.",
  restarting: "The session is restarting. What you say is kept…",
  nobody: "Nobody else is here. Claude comes in when a session opens its line with this code.",
  left: "Nobody else is here. Claude has left, and can come back by itself.",
  connected: "Connected",
};
/** In place of "Connected". */
export const NOW = {
  speaking: "Speaking",
  muted: "Muted",
  off: "Microphone off",
  hearing: "Hearing you",
  listening: "Listening",
  chat: "Chat only",
  /** The button is held, and the microphone doesn't give anything yet. */
  opening: "Wait…",
};
export const KEPT = " What you say is kept…";

/** Under the large word on a computer, as long as a session is there. */
export const IN_THE_CALL = "Claude is in the call.";

/** On the form, after a call that didn't begin or has ended by itself. */
export const PROBLEM = {
  elsewhere:
    "Another page has this page's place in the call. This page stays out until you come back here.",
  putOut: "The session has taken this page out of the call. It stays out until you come back here.",
  unable:
    "This browser can't connect to the Mac: it has no WebRTC, or it is switched off. Open the page in Chrome or Safari.",
  noChat: "The program on the Mac is too old for chat only. Press Call to join with sound.",
};

/** While another page has the place. `who` is what was typed there. */
export const takenBy = (who: string) =>
  who ? `${who} is in this call on another page.` : "Another page is in this call.";

/** For a link to a task. A number alone says little, so the title stands there where it is known. */
export const TASK = {
  later: "The task opens once you've joined.",
  elsewhere: "Opened in the tab with your call: ",
  unknownElsewhere: "Your call is open in another tab, but this task isn't in its list.",
  unknown: "This task isn't in this call's list.",
  leftOut: "This task isn't in this call's list. Older finished tasks aren't sent.",
  noList: "The list of tasks hasn't come yet.",
  gone: "This task is not in the list any more.",
};

/** Below the buttons. */
export const NOTICE = {
  voiceOff: "The voice is off. Press anything to turn it on.",
  quiet: "Quiet: press anything to hear me.",
  deaf: "There has been no connection for a minute, so nothing is recorded any more. What you said before is kept.",
  nobody:
    "Nobody hears you. Your microphone is off until a session is back. Nothing you say now is kept or sent later.",
  waited: "You're muted, because this page joined by itself after a wait. Unmute to talk.",
  notYet: "Nobody hears you yet. Nothing you say now is kept.",
  notNow: "Nobody hears you right now.",
  later: "Nobody hears you right now. What you say in the first minute is sent later.",
  micStopped: "The microphone has stopped. You can't be heard.",
  // Why it doesn't open, and what to do. The button is WAKE.microphone.
  noMic: "You can't be heard: no microphone was found. Connect one, and the page will use it.",
  micBusy:
    "You can't be heard: the microphone doesn't start. End other programs or phone calls that may use it.",
  micRefused:
    "You can't be heard: the microphone isn't allowed. Allow it next to the page's address or in your device's settings.",
  micBlocked:
    "You can't be heard: your device blocks the microphone. Allow it for the browser in the device's settings.",
  micUnable:
    "You can't be heard: this browser offers no microphone. Open the page in Chrome or Safari.",
  tooSoon: "The microphone wasn't open yet. Hold the button again to talk.",
  micSlow: "Still waiting for sound from the microphone. Is the headset muted?",
  micDead: "No sound comes from the microphone. Turn the screen on, and check the microphone.",
  speechDown: "Speech isn't running. What you say is kept, and its words follow.",
  speechStarts: "Speech is starting…",
  lastWords: "Your last words are still being worked out…",
};

/** On the large button above the transcript. */
export const WAKE = {
  both: "Press to turn on microphone and sound",
  sound: "Press to turn on the sound",
  /** The device has stopped the sound during the call. */
  again: "Tap anywhere to hear me again",
  heardAgain: "Tap anywhere to hear me again. Until then nobody hears you.",
  /** What is said until then is lost. */
  heard: "Nobody hears you yet. Press anywhere to hear and be heard.",
  microphone: "Press to turn on the microphone",
};

/** While the page looks for the session or connects. What it says about keeping follows the
    microphone: before the first join, muted or without a held button nothing is recorded. */
export function nobodyHears(
  call: Pick<Call, "phase" | "hubGone" | "listening"> & { numbers: { joins: number } },
): string {
  if (call.phase === "out" || (call.phase === "in" && !call.hubGone)) return "";
  if (call.listening) return NOTICE.later;
  return call.numbers.joins === 0 ? NOTICE.notYet : NOTICE.notNow;
}

/** The page has another address now. */
export const MOVE = {
  page: "This page has a new address",
  countdown: (seconds: number) => `This page goes there in ${seconds} seconds.`,
  inCall: "You're in the call, so it doesn't go there by itself.",
  pressCall:
    "There, press Call once. Your name, settings and text come along. If the browser asks for the microphone again, allow it.",
  text: "This page waits, because the message you haven't sent would stay behind.",
  lost: "Something you said hasn't arrived yet and would be lost. Press Go now to go all the same.",
  hidden: "This page waits until you see it.",
  pageStays: "Stay here: you can use this page as before.",
  laterStays: "Later: the call goes on here, and the page goes there after you hang up.",
};
