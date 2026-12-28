// The rule for replies of one call: when a reply plays, stops, or is never said.
// A pure function: `step` gets a state, an event and the time, and returns a new state and what is to be done.
// It knows no sockets, files or sound, so every order of events can be tested with a clock of the test's own.

/** So long a page may be away (reload, short loss of the network) before the call counts as empty. */
export const PAGE_AWAY_MS = 60_000;
/** So long a reply waits for speech that is not there, before only its text counts. */
export const NO_SPEECH_MS = 60_000;
/** So long the reply that is playing may go on after the session has left. */
export const LAST_REPLY_MS = 60_000;
/** After the page has gone: so long its unsettled sound may keep replies waiting. */
export const OLD_SOUND_MS = 10_000;
/**
 * So long the user must be quiet, in all, before their words go to the session. Speech ends a piece
 * after a shorter pause, or in the middle of a sentence after 40 seconds, and that is no end of what they say.
 */
export const FINISHED_MS = 2500;
/** Something is heard, but no word of it is recognised: after so long it is noise, and words don't wait for it. */
const NOISE_MS = 3000;
/** So long words wait for speech that is at work but says nothing: no new word, or sound it has not settled. */
const STUCK_MS = 10_000;
/** A reply goes on so much before the place that was heard last, so that the user finds back into the sentence. */
const GO_BACK_MS = 1000;
/** Only used while the length of a reply's sound is not known yet. */
const MS_PER_CHARACTER = 65;

export type EndState = "heard" | "cut" | "withdrawn" | "failed";

export interface Unheard {
  entry: string;
  text: string;
  heard: number;
  state: "cut" | "withdrawn";
}

interface Reply {
  entry: string;
  text: string;
  read: number;
  playing: boolean;
  /** It was playing when the page lost its connection, and may go on there. */
  paused?: boolean;
  /** It was waiting then. A page that can't say whether it kept sound doesn't get it any more. */
  waited?: boolean;
  /** Said by the hub itself. The session hasn't written it, so it isn't told of it, and it may be gone. */
  byHub?: boolean;
  /** Said by the hub when the session had already gone: silent from then on, however it stands. */
  until?: number;
  /** Milliseconds of sound that speech has made so far, and whether that is all of it. */
  madeMs: number;
  whole: boolean;
  playedMs: number;
  /** After so many milliseconds, so many characters of the text have been said, where speech tells it. */
  marks: { ms: number; characters: number }[];
}

interface Utterance {
  id: string;
  /** The reply that was playing when it began. */
  over?: string;
  at: number;
  /** When words of it were recognised last. Without that it can be noise. */
  liveAt?: number;
}

/** Words that are stored, but the session gets them only when the user has finished. */
interface Kept {
  /** The number of the first ones. All that is newer waits too, so the order stays. */
  from: number;
  since: number;
  /** Since when the user has been quiet. */
  quietAt: number;
}

/** Sound up to `n` has to be settled before anything plays again. */
interface Settling {
  stream: string;
  n: number;
  at: number;
  until?: number;
  /** There are words in it, or a button was held: somebody was talking, and it wasn't only a sound. */
  words?: boolean;
}

export interface State {
  replies: Reply[];
  unheard: Unheard[];
  /** The reply stopped last. The page reports once more how much of it came out. */
  stopped?: Reply;
  open: Utterance[];
  held: boolean;
  settling?: Settling;
  kept?: Kept;
  /** The user has let go of the button and said nothing since, so they have finished. */
  letGo: boolean;
  /** When the user last said something, or held the button. */
  spokeAt?: number;
  /** A reply was refused because they were talking. Until one is taken or words are handed over. */
  refused: boolean;
  /** 0: words are never kept. */
  finishedMs: number;
  quieter: boolean;
  /** Nobody may hear anything until the user is back. There are no replies while this holds. */
  quiet: boolean;
  /** Not heard in a quiet night. The user is back but has said nothing yet, and shall speak first. */
  later: Unheard[];
  /** The session has left: what plays may be finished until then. */
  lastUntil?: number;
  lastWords: number;
  /** When the page went away. `null`: it is here. `undefined`: it was never here. */
  pageGoneAt: number | null | undefined;
  /** When speech went away. `null`: it is here. */
  speechGoneAt: number | null;
}

export type Event =
  | { type: "say"; entry: string; text: string; read: number; byHub?: boolean }
  | { type: "made"; entry: string; ms: number; last: boolean; characters?: number }
  | { type: "make-failed"; entry: string }
  | { type: "played"; entry: string; ms: number; end: boolean }
  | { type: "sound"; utterance: string }
  | { type: "live"; utterance: string }
  /** `back`: typed, so the user is there, and a quiet night ends. */
  /** `goOn`: typed, and no order to stop, so what is being said goes on to its end. */
  /** `atOnce`: it must not wait. `quietMs`: so long nobody had spoken when it came. */
  | {
      type: "final";
      utterance: string;
      seq: number;
      back?: boolean;
      goOn?: boolean;
      atOnce?: boolean;
      quietMs?: number;
    }
  /** The user has done something that the session gets now, and what they said before it comes first. */
  | { type: "finished" }
  /** A reply was not taken because the user is talking. */
  | { type: "refused" }
  /** It is not the call of that session any more. */
  | { type: "refused-over" }
  | { type: "nothing"; utterance: string }
  | { type: "hold" }
  | { type: "release"; stream: string; n: number }
  | { type: "settled"; stream: string; through: number }
  /**
   * `heard`: the same page is back after a lost connection, and says how far it has played. `null`: nothing.
   * Without it, it can't go on. `stopped`: the user has pushed it aside meanwhile.
   * `kept`: sound of the user up to there is still to come.
   */
  | {
      type: "page-here";
      heard?: { entry: string; ms: number; end: boolean; stopped?: boolean } | null;
      kept?: { stream: string; n: number };
    }
  /** `lost`: only the connection, so a reply can go on when the page is back. */
  | { type: "page-gone"; lost?: boolean }
  | { type: "speech-here" }
  | { type: "speech-gone"; stream?: string; n?: number }
  /** Speech is not there and is not about to come. */
  | { type: "speech-down" }
  /** Tell the session now what was not heard, whether or not a page is there. */
  | { type: "tell" }
  /** The session has left the call, or its connection has ended. */
  | { type: "session-gone" }
  | { type: "session-here" }
  | { type: "quiet" }
  /** The user is there, and that ends a quiet night. */
  | { type: "back" }
  | { type: "tick" };

export type Effect =
  | { do: "make"; entry: string }
  | { do: "drop"; entry: string }
  | { do: "begin"; entry: string }
  | { do: "stop"; entry: string }
  /** The page is gone in the middle of it. `resume`: on from this millisecond. */
  | { do: "pause"; entry: string }
  | { do: "resume"; entry: string; ms: number }
  | { do: "level"; level: number; ms: number }
  | { do: "state"; entry: string; state: "playing" | EndState; heard: number }
  /** Tell the session. Without `utterance` there were no words, only replies that were not heard. */
  | { do: "words"; utterance?: string; over?: string; goesOn?: true; unheard: Unheard[] }
  /** The user has finished: the session gets the words that were kept, for so long. */
  | { do: "hand-over"; ms: number };

export function initial(
  options: Partial<
    Pick<
      State,
      "unheard" | "lastWords" | "pageGoneAt" | "quiet" | "finishedMs" | "refused" | "lastUntil"
    >
  > & {
    now: number;
    /** After a restart: the first words that the session has not been sent. */
    keptFrom?: number;
  },
): State {
  const { now, keptFrom, finishedMs = 0 } = options;
  return {
    replies: [],
    unheard: options.unheard ?? [],
    ...(options.lastUntil === undefined ? {} : { lastUntil: options.lastUntil }),
    open: [],
    held: false,
    ...(keptFrom !== undefined && finishedMs > 0
      ? { kept: { from: keptFrom, since: now, quietAt: now } }
      : {}),
    letGo: false,
    refused: options.refused ?? false,
    // Whoever was talking when the hub ended may still be at it.
    ...(options.refused ? { spokeAt: now } : {}),
    finishedMs,
    quieter: false,
    quiet: options.quiet ?? false,
    later: [],
    lastWords: options.lastWords ?? 0,
    pageGoneAt: options.pageGoneAt,
    speechGoneAt: now,
  };
}

/** A reply is being said, or may go on in a moment. */
export const isPlaying = (state: State): boolean =>
  state.replies.some((r) => r.playing || r.paused);

/** Somebody is talking or only pausing, or what was said is not settled yet. */
export const isTalking = (state: State): boolean =>
  state.open.length > 0 || state.held || state.settling !== undefined || state.kept !== undefined;

/**
 * The user is talking, or has not finished: a reply would only be shown and taken back. A mere sound is not
 * enough, and nothing holds a reply up for longer than it holds up the user's own words.
 */
export const isSpeaking = (s: State, now: number): boolean =>
  s.held ||
  s.kept !== undefined ||
  (s.settling?.words === true && now - s.settling.at < STUCK_MS) ||
  s.open.some(({ liveAt }) => liveAt !== undefined && now - liveAt < STUCK_MS);

/** A reply was refused, no words came of it, and now one would be taken. */
export const isQuietDue = (s: State, now: number): boolean =>
  s.refused && !isSpeaking(s, now) && hasFinished(s, { quietAt: s.spokeAt ?? 0 }, now);

function hasFinished(s: State, { quietAt }: Pick<Kept, "quietAt">, now: number): boolean {
  if (s.held || (s.settling && now - s.settling.at < STUCK_MS)) return false;
  // Speech cuts steady noise into short pieces, so each alone would hold the words up again and again.
  const maybeNoise = now - quietAt < s.finishedMs + NOISE_MS;
  const goesOn = ({ at, liveAt }: Utterance) =>
    liveAt === undefined ? maybeNoise && now - at < NOISE_MS : now - liveAt < STUCK_MS;
  if (s.open.some(goesOn)) return false;
  return s.letGo || now - quietAt >= s.finishedMs;
}

/** The session had not read the last words when it wrote this. */
export const isStale = (state: State, read: number): boolean => read < state.lastWords;

/** Nobody is there who could hear a reply, and nobody is about to come back. */
export const isEmpty = (state: State, now: number): boolean =>
  state.pageGoneAt === undefined ||
  (state.pageGoneAt !== null && now - state.pageGoneAt >= PAGE_AWAY_MS);

export function step(
  before: State,
  event: Event,
  now: number,
): { state: State; effects: Effect[] } {
  const state = structuredClone(before);
  const effects: Effect[] = [];
  apply(state, event, now, effects);
  if (before.held || state.held) state.spokeAt = now;
  settle(state, now, effects);
  return { state, effects };
}

function apply(s: State, event: Event, now: number, out: Effect[]): void {
  switch (event.type) {
    case "say":
      if (s.quiet) {
        notHeard(s, event, 0, "withdrawn");
        return;
      }
      // One of the hub's own isn't the session's answer, so the session still waits to hear that it is quiet.
      if (!event.byHub) s.refused = false;
      s.replies.push({
        entry: event.entry,
        text: event.text,
        read: event.read,
        playing: false,
        madeMs: 0,
        whole: false,
        playedMs: 0,
        marks: [],
        ...(event.byHub ? { byHub: true } : {}),
        ...(event.byHub && s.lastUntil !== undefined ? { until: now + LAST_REPLY_MS } : {}),
      });
      if (s.speechGoneAt === null) out.push({ do: "make", entry: event.entry });
      return;

    case "made": {
      const reply = s.replies.find((r) => r.entry === event.entry);
      if (!reply) return;
      reply.madeMs += event.ms;
      reply.whole ||= event.last;
      if (event.characters !== undefined)
        reply.marks.push({ ms: reply.madeMs, characters: event.characters });
      return;
    }

    case "make-failed": {
      const reply = s.replies.find((r) => r.entry === event.entry);
      if (!reply) return;
      if (reply.playing) out.push({ do: "stop", entry: reply.entry });
      remove(s, reply);
      out.push({ do: "state", entry: reply.entry, state: "failed", heard: heardCharacters(reply) });
      return;
    }

    case "played": {
      // The page also reports an end when it only stopped, so this one ends in `page-here`.
      const paused = s.replies.find((r) => r.paused && r.entry === event.entry);
      if (paused) {
        paused.playedMs = Math.max(paused.playedMs, event.ms);
        return;
      }
      const reply = s.replies.find((r) => r.playing && r.entry === event.entry);
      if (reply) {
        reply.playedMs = Math.max(reply.playedMs, event.ms);
        if (!event.end) return;
        remove(s, reply);
        out.push({ do: "state", entry: reply.entry, state: "heard", heard: reply.text.length });
        return;
      }
      if (s.stopped?.entry !== event.entry) return;
      s.stopped.playedMs = Math.max(s.stopped.playedMs, event.ms);
      const heard = heardCharacters(s.stopped);
      const told = [...s.later, ...s.unheard].find((u) => u.entry === event.entry);
      if (told) told.heard = heard;
      out.push({ do: "state", entry: event.entry, state: "cut", heard });
      if (event.end) s.stopped = undefined;
      return;
    }

    case "sound": {
      utterance(s, event.utterance, now);
      if (s.quieter || !s.replies.some((r) => r.playing)) return;
      s.quieter = true;
      out.push({ do: "level", level: 0.5, ms: 500 });
      return;
    }

    case "live":
      utterance(s, event.utterance, now).liveAt = now;
      s.spokeAt = now;
      silence(s, out);
      return;

    case "final": {
      const spoken = event.goOn ? s.replies.find((r) => r.playing || r.paused) : undefined;
      const { over = spoken?.entry } = utterance(s, event.utterance, now);
      silence(s, out, (r) => r !== spoken);
      // It was said before these words, and is still to be finished, also after a lost connection.
      if (spoken) spoken.read = Math.max(spoken.read, event.seq);
      close(s, event.utterance);
      if (event.back) s.quiet = false;
      else s.spokeAt = now - (event.quietMs ?? 0);
      // These words reach the session, now or when the user has finished.
      s.refused = false;
      s.unheard = [...s.later, ...s.unheard];
      s.later = [];
      s.lastWords = Math.max(s.lastWords, event.seq);
      out.push({
        do: "words",
        utterance: event.utterance,
        ...(over ? { over } : {}),
        ...(spoken ? { goesOn: true } : {}),
        unheard: s.unheard,
      });
      s.unheard = [];
      if (event.back || event.atOnce) s.kept = undefined;
      else if (s.finishedMs > 0)
        s.kept = {
          from: s.kept?.from ?? event.seq,
          since: s.kept?.since ?? now,
          // While the next piece is there already, it has not been quiet.
          quietAt: now - (s.open.length > 0 ? 0 : (event.quietMs ?? 0)),
        };
      return;
    }

    case "finished":
      if (s.kept) s.refused = false;
      s.kept = undefined;
      return;

    case "refused":
      s.refused = true;
      return;

    case "refused-over":
      s.refused = false;
      return;

    case "nothing":
      if (s.open.some((u) => u.id === event.utterance && u.liveAt !== undefined)) {
        s.spokeAt = now;
        if (s.kept) s.kept.quietAt = now;
      }
      close(s, event.utterance);
      if (!s.quieter || s.open.length > 0) return;
      s.quieter = false;
      out.push({ do: "level", level: 1, ms: 300 });
      return;

    case "hold":
      s.held = true;
      s.letGo = false;
      s.settling = undefined;
      silence(s, out);
      return;

    case "release":
      if (!s.held) return;
      s.held = false;
      s.letGo = true;
      s.settling = { stream: event.stream, n: event.n, at: now, words: true };
      return;

    case "settled":
      if (s.settling?.stream === event.stream && event.through >= s.settling.n)
        s.settling = undefined;
      return;

    case "page-here": {
      const paused = s.replies.find((r) => r.paused);
      // The same page after a new connection: what it was playing is gone with the old one, and whether
      // a button is still held is not known.
      if (s.pageGoneAt === null) {
        s.held = false;
        silence(s, out);
      } else if (paused) {
        if (event.heard?.entry === paused.entry)
          paused.playedMs = Math.max(paused.playedMs, event.heard.ms);
        const isOver =
          (event.heard?.entry === paused.entry && event.heard.end) ||
          (paused.whole && paused.playedMs >= paused.madeMs);
        const isStopped = event.heard?.entry === paused.entry && event.heard.stopped;
        if (event.heard === undefined || isStopped) cut(s, paused, out);
        else if (isOver) {
          remove(s, paused);
          const { entry, text } = paused;
          out.push({ do: "state", entry, state: "heard", heard: text.length });
        }
      }
      // An older page doesn't say whether the user has spoken meanwhile.
      if (event.heard === undefined)
        for (const reply of s.replies.filter((r) => r.waited)) withdraw(s, reply, out);
      for (const reply of s.replies) reply.waited = false;
      // It can have words in it, and then no reply from before may go on.
      if (event.kept) s.settling = { ...event.kept, at: now, until: now + PAGE_AWAY_MS };
      s.pageGoneAt = null;
      return;
    }

    case "page-gone":
      if (s.pageGoneAt === null || s.pageGoneAt === undefined) s.pageGoneAt = now;
      s.held = false;
      // The next page may come with a new stream, so sound of this one must not hold it up for ever.
      if (s.settling) s.settling.until ??= now + OLD_SOUND_MS;
      if (!event.lost) return silence(s, out);
      for (const reply of s.replies) {
        reply.waited = !reply.playing && !reply.paused;
        if (!reply.playing) continue;
        reply.playing = false;
        reply.paused = true;
        s.quieter = false;
        out.push({ do: "pause", entry: reply.entry });
      }
      return;

    case "speech-here":
      s.speechGoneAt = null;
      for (const reply of s.replies) {
        if (reply.playing || reply.paused) continue;
        // What the process before has made is thrown away, so that a reply never has two halves.
        startOver(reply);
        out.push({ do: "make", entry: reply.entry });
      }
      return;

    case "speech-gone": {
      s.speechGoneAt = now;
      const playing = s.replies.find((r) => r.playing);
      if (playing) cut(s, playing, out);
      for (const reply of [...s.replies]) {
        if (!reply.paused) startOver(reply);
        // The rest of it is never made. If all of it is there, it needs no speech any more.
        else if (!reply.whole) cut(s, reply, out);
      }
      // Somebody was talking: the new process hears that sound again, and until then nothing plays.
      if (s.open.length > 0 && event.stream !== undefined && event.n !== undefined)
        s.settling = {
          stream: event.stream,
          n: event.n,
          at: now,
          words: s.open.some((u) => u.liveAt !== undefined),
        };
      s.open = [];
      return;
    }

    case "speech-down":
      failWaiting(s, out);
      return;

    case "tell":
      s.unheard = [...s.later, ...s.unheard];
      s.later = [];
      if (s.unheard.length === 0) return;
      out.push({ do: "words", unheard: s.unheard });
      s.unheard = [];
      return;

    case "session-gone":
      for (const reply of s.replies.filter((r) => !r.playing && !r.paused)) withdraw(s, reply, out);
      s.lastUntil ??= now + LAST_REPLY_MS;
      return;

    case "session-here":
      s.lastUntil = undefined;
      // It may say that no session is there.
      silence(
        s,
        out,
        (r) => r.until !== undefined || (r.byHub === true && !r.playing && !r.paused),
      );
      return;

    case "quiet":
      silence(s, out);
      s.quiet = true;
      return;

    case "back":
      if (!s.quiet) return;
      s.quiet = false;
      s.later.push(...s.unheard);
      s.unheard = [];
      return;

    case "tick":
      if (s.settling?.until !== undefined && now >= s.settling.until && s.open.length === 0)
        s.settling = undefined;
      if (s.lastUntil !== undefined) {
        const { lastUntil } = s;
        silence(s, out, ({ until }) => now >= (until ?? lastUntil));
      }
      if (s.speechGoneAt !== null && now - s.speechGoneAt >= NO_SPEECH_MS) failWaiting(s, out);
      return;
  }
}

/** Nobody will hear these. Their text is on the page, and the session is told by their state. */
function failWaiting(s: State, out: Effect[]): void {
  for (const reply of s.replies.filter((r) => !r.playing && !r.paused)) {
    remove(s, reply);
    out.push(
      { do: "state", entry: reply.entry, state: "failed", heard: 0 },
      { do: "drop", entry: reply.entry },
    );
  }
}

/** What follows from the state after every event, whichever it was. */
function settle(s: State, now: number, out: Effect[]): void {
  const here = s.pageGoneAt === null;
  const empty = isEmpty(s, now);
  // Said while the page was only away for a moment, but it did not come back: the text is all that is left.
  if (empty) {
    // Part of this one was heard, so it is told like any other that was interrupted.
    for (const reply of s.replies.filter((r) => r.paused)) cut(s, reply, out);
    failWaiting(s, out);
  }
  if (s.kept && hasFinished(s, s.kept, now)) {
    out.push({ do: "hand-over", ms: now - s.kept.since });
    s.kept = undefined;
    s.refused = false;
  }

  const somebodyTalks = isTalking(s);
  // In a quiet night this waits for the next words. Told at once, the session could answer that nobody
  // heard it, which nobody hears either, and so on until the morning.
  if (
    !s.quiet &&
    s.unheard.length > 0 &&
    ((here && !somebodyTalks) || (empty && s.pageGoneAt !== undefined))
  ) {
    out.push({ do: "words", unheard: s.unheard });
    s.unheard = [];
  }

  if (s.quiet || !here || somebodyTalks || s.replies.some((r) => r.playing)) return;
  // Looked at again right before it plays, not only when it was sent.
  for (const reply of s.replies.filter((r) => isStale(s, r.read))) withdraw(s, reply, out);
  const next = s.replies[0];
  if (!next || (next.madeMs === 0 && !next.whole)) return;
  next.playing = true;
  s.quieter = false;
  if (next.paused) {
    next.paused = false;
    out.push({ do: "resume", entry: next.entry, ms: Math.max(0, next.playedMs - GO_BACK_MS) });
    return;
  }
  out.push(
    { do: "state", entry: next.entry, state: "playing", heard: 0 },
    { do: "begin", entry: next.entry },
  );
}

/** Stops what is playing and takes back what waits. None of it is ever played later. */
function silence(s: State, out: Effect[], which: (reply: Reply) => boolean = () => true): void {
  for (const reply of s.replies.filter(which)) {
    if (reply.playing || reply.paused) cut(s, reply, out);
    else withdraw(s, reply, out);
  }
}

function cut(s: State, reply: Reply, out: Effect[]): void {
  remove(s, reply);
  s.stopped = reply;
  s.quieter = false;
  const heard = heardCharacters(reply);
  notHeard(s, reply, heard, "cut");
  out.push(
    { do: "stop", entry: reply.entry },
    { do: "state", entry: reply.entry, state: "cut", heard },
  );
  if (!reply.whole) out.push({ do: "drop", entry: reply.entry });
}

function notHeard(
  s: State,
  { entry, text, byHub }: Pick<Reply, "entry" | "text" | "byHub">,
  heard: number,
  state: Unheard["state"],
): void {
  if (!byHub) s.unheard.push({ entry, text, heard, state });
}

function withdraw(s: State, reply: Reply, out: Effect[]): void {
  remove(s, reply);
  notHeard(s, reply, 0, "withdrawn");
  out.push(
    { do: "state", entry: reply.entry, state: "withdrawn", heard: 0 },
    { do: "drop", entry: reply.entry },
  );
}

function startOver(reply: Reply): void {
  reply.madeMs = 0;
  reply.whole = false;
  reply.marks = [];
}

function remove(s: State, reply: Reply): void {
  s.replies = s.replies.filter((r) => r !== reply);
}

function utterance(s: State, id: string, now: number): Utterance {
  const known = s.open.find((u) => u.id === id);
  if (known) return known;
  const over = s.replies.find((r) => r.playing)?.entry;
  const fresh: Utterance = { id, at: now, ...(over ? { over } : {}) };
  // While the sound from before is not settled, this can still be what was said with the button held.
  if (!s.settling) s.letGo = false;
  s.open.push(fresh);
  return fresh;
}

function close(s: State, id: string): void {
  s.open = s.open.filter((u) => u.id !== id);
}

/** How much of the reply that is playing has been heard so far. */
export function heardOf(state: State, entry: string): number | undefined {
  const reply = state.replies.find((r) => r.playing && r.entry === entry);
  return reply && heardCharacters(reply);
}

function heardCharacters(reply: Reply): number {
  const after = reply.marks.findIndex((m) => m.ms >= reply.playedMs);
  if (after !== -1) {
    const from = reply.marks[after - 1] ?? { ms: 0, characters: 0 };
    const to = reply.marks[after] as { ms: number; characters: number };
    const share = to.ms > from.ms ? (reply.playedMs - from.ms) / (to.ms - from.ms) : 1;
    return Math.min(
      reply.text.length,
      Math.floor(from.characters + (to.characters - from.characters) * share),
    );
  }
  const total = reply.whole
    ? reply.madeMs
    : Math.max(reply.madeMs, reply.text.length * MS_PER_CHARACTER);
  if (total <= 0) return 0;
  return Math.min(reply.text.length, Math.floor((reply.text.length * reply.playedMs) / total));
}
