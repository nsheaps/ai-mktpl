// Failed attempts to join that a page tells about once it is in, for the log.
import type { LogFields } from "./log";
import { versionOf } from "./versions";

const MOST_TRIES = 20;
/** Only these get into the log, since any other text could be a name or a code. The page's words, then the link's. */
const STAGES = [
  ...["looking", "connecting", "asking"],
  ...["preparing", "meeting", "waiting", "opening", "open"],
];
const REASONS = [
  ...["no-meeting-point", "nobody-answered", "no-direct-way", "no-answer", "no-session"],
  ...["refused", "refused-version", "refused-clock", "turned-down", "taken", "put-out"],
  ...["no-direct-connection", "lost"],
];

const word = (value: unknown, known: string[]): string | undefined =>
  value === undefined ? undefined : (known.find((one) => one === value) ?? "other");

/** Whatever is odd is left out, and refuses nothing. `ahead`: so much the page's clock is ahead of the hub's. */
export function triesOf(value: unknown, ahead: number, now: number): LogFields[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-MOST_TRIES).flatMap((one) => {
    if (one === null || typeof one !== "object" || !Number.isSafeInteger(one.at)) return [];
    const { at, stage, reason, version } = one as Record<string, unknown>;
    return [
      {
        triedAt: Math.min(Number(at) - ahead, now),
        stage: word(stage, STAGES),
        reason: word(reason, REASONS),
        version: versionOf({ version }).version,
      },
    ];
  });
}
