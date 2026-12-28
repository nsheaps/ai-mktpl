// How something the user sent has failed.

export class CallError extends Error {
  constructor(
    readonly code: string,
    text: string,
    /** With `busy`: this page may take the place of the one in the call. */
    readonly same = false,
    /** With `busy`: the name typed on the page in the call, if the hub says it. */
    readonly who = "",
    /** With `busy`: `put-out` if the session has put this page out. */
    readonly why = "",
  ) {
    super(text);
  }
}

/** It went out, but nobody has said that it arrived. */
export const isUnsure = (error: Error) => error instanceof CallError && error.code === "unsure";
export const unsure = () =>
  new CallError("unsure", "not confirmed before the call ended. It may have arrived.");

/** What became of a text of the user that was not taken. */
export const notTaken = (error: Error) =>
  isUnsure(error) ? error.message : `not sent. ${error.message}`;
