// How long the hub goes on taking what is said once the session is gone.

const MINUTE_MS = 60_000;
export const LISTEN_MS = 5 * MINUTE_MS;
export const MOST_MINUTES = 30;

/** From a setting in minutes. Nothing if it is no number from 0 to 30; then the default holds. */
export function listenMs(minutes: string): number | undefined {
  const text = minutes.trim();
  const n = text === "" ? Number.NaN : Number(text);
  return n >= 0 && n <= MOST_MINUTES ? n * MINUTE_MS : undefined;
}
