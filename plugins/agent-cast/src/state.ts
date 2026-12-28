// What a device says about itself, in words. Said as soon as it is found, not only when something is
// to be shown on it.
import type { App } from "./connection.ts";

export type State = {
  app?: App;
  /** It says that it is in standby or not the active input. */
  elsewhere: boolean;
  /** It says that it is the active input. */
  here: boolean;
};

/** Some apps have no name, and then only their ID can be said. */
export const nameOf = ({ displayName, appId }: App): string => displayName || `the app ${appId}`;

/** To be typed after --replace. The name comes from the device and may end up in a shell. */
export function wordFor({ displayName = "", appId }: App): string {
  const plain = /^[\p{L}\p{N} .+-]+$/u;
  return [displayName, appId].find((one) => plain.test(one)) ?? "<app>";
}

/** Whether the user was told of just this app. */
export const isCalled = (app: App, name: string | undefined): boolean =>
  name !== undefined &&
  [app.displayName, app.appId, nameOf(app)].some(
    (one) => one?.toLowerCase() === name.trim().toLowerCase(),
  );

/** An app that somebody has opened on the TV itself may not be among what it reports. */
export function inWords({ app, elsewhere, here }: State): string {
  const other = "not showing its Cast screen, somebody may be watching something else";
  if (app) return `busy with ${nameOf(app)}${elsewhere ? `, and ${other}` : ""}`;
  if (elsewhere) return other;
  if (here) return "showing its Cast screen, nothing running";
  return "nothing running, but it doesn't say whether something else is showing";
}

/** For the report, when it was shown on the user's word all the same. */
export const BEFORE = "Before that, it said that it wasn't showing its Cast screen.";

export const NO_ANSWER = "doesn't say what it is doing, may be asleep";
