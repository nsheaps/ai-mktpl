/**
 * What a program in the background gets of the session's environment. It goes on running after the session, so it
 * must not keep the session's tokens. Each name is written out: a pattern would let through what nobody has looked at.
 *
 * Give this to every `Bun.spawn`. Without `env`, Bun hands on everything it began with, even what was deleted since.
 */
const NAMES = [
  "PATH",
  "HOME",
  "USER",
  "TMPDIR",
  // `say` and `ps` read these.
  "LANG",
  "LC_ALL",
  "LC_COLLATE",
  "LC_CTYPE",
  "LC_MESSAGES",
  "LC_MONETARY",
  "LC_NUMERIC",
  "LC_TIME",
  // Only paths of files with certificates. Bun needs them in networks that look into encrypted connections.
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  // Whoever has set it wants no reports to be sent: Bun then sends none after a crash.
  "DO_NOT_TRACK",
  // The hub and the link.
  "AGENT_COMMS_DIR",
  "AGENT_COMMS_LINK",
  "AGENT_COMMS_PAGE",
  "AGENT_COMMS_SPEED",
  "AGENT_COMMS_FINISHED_MS",
  "AGENT_COMMS_LISTEN_MINUTES",
  "AGENT_COMMS_MESSAGES_BETWEEN",
  "AGENT_COMMS_MESSAGES_TO_ONE",
  "AGENT_COMMS_BROKERS",
  "AGENT_COMMS_STUN",
  // 1Password's `op`: where it is, and which account. Never its token.
  "AGENT_COMMS_OP",
  "OP_ACCOUNT",
  "XDG_CONFIG_HOME",
  // Speech.
  "OLLAMA_MODELS",
];

export function ownEnv(): Record<string, string> {
  const own: Record<string, string> = {};
  for (const name of NAMES) {
    const value = process.env[name];
    if (value !== undefined) own[name] = value;
  }
  return own;
}
