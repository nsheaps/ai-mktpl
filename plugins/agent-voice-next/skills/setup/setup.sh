#!/bin/bash
# What the voice call needs on this Mac, and the only place that fetches it.
#
#   setup.sh                      looks, and says what is missing with source, size and licence. Fetches nothing.
#   setup.sh get <part> ...       fetches these parts: link, speech, model, voice, whisper
#            --registry <address>   npm packages from there. It is kept for this plugin and changes nothing of npm's.
#            --from <folder>        takes the files from there and fetches nothing. For one model also the file itself.
#   setup.sh without <part> ...   the user doesn't want model or voice: no reminder at the start of a session any more
#   setup.sh try                  the voice says a sentence into a file and hearing reads it. Nothing is played.
#
# Each file is kept only if its checksum is right. Scripts of packages never run.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
data="${AGENT_COMMS_DIR:-$HOME/.agent-comms}"
kept="$data/registry"
public="https://registry.npmjs.org/"
BUN="${AGENT_COMMS_BUN:-bun}"
stop() { echo "STOP: $*" >&2; exit 1; }

# The address that npm or Bun on this Mac would use. Only this one line of their files is read: others can
# have passwords.
bunfig="${XDG_CONFIG_HOME:-$HOME}/.bunfig.toml"
line_of() { [[ -r "$1" ]] && sed -nE "$2" "$1" | tail -n 1 || true; } # <file> <what to take>
registry() {
  local found="$1"
  [[ -n "$found" ]] || found="$(cat "$kept" 2>/dev/null || true)"
  [[ -n "$found" ]] || found="${BUN_CONFIG_REGISTRY:-${NPM_CONFIG_REGISTRY:-${npm_config_registry:-}}}"
  [[ -n "$found" ]] || found="$(line_of "$HOME/.npmrc" 's/^[[:space:]]*registry[[:space:]]*=[[:space:]]*"?([^"[:space:]]+).*/\1/p')"
  [[ -n "$found" ]] || found="$(line_of "$bunfig" 's/^[[:space:]]*registry[[:space:]]*=[^"]*"(http[^"]+)".*/\1/p')"
  [[ -n "$found" ]] || found="$public"
  # Anywhere, since a password can hold a / or a ?. The address is printed later.
  [[ "$found" != *[@?\#]* ]] || stop "the registry's address has a name or password in it, or a ?, @ or #. Give it without: --registry <address>. Bun takes the sign-in from ~/.npmrc."
  [[ "$found" =~ ^https://[^[:space:]]+$ || "$found" =~ ^http://127\.0\.0\.1:[0-9]+/?$ ]] || stop "the registry's address has to begin with https://."
  echo "${found%/}/"
}

# A registry that is set for one group of packages goes before every other, also before --registry.
groups='noble|node-datachannel|koromix|transcribe-cpp'
own_registries() { # the group and the host only: the rest can hold a password, however it is written
  cat "$HOME/.npmrc" "$bunfig" 2>/dev/null |
    sed -nE 's#^[[:space:]]*"?@?('"$groups"')(:registry)?"?[[:space:]]*=.*https?://(.*)$#@\1 \3#p' |
    while read -r group rest; do
      host="${rest%%[/?\#\"[:space:]]*}"
      # An @ behind that end can be a password's own, and then the host isn't known.
      if [[ "${rest#"$host"}" == *@* ]]; then host=""; fi
      host="${host##*@}"
      host="${host%%:*}"
      if [[ ! "$host" =~ ^([A-Za-z0-9-]+\.)+[A-Za-z0-9-]+$|^localhost$ ]]; then host="an address of its own"; fi
      echo "$group $host"
    done || true
}

facts="" # name, there or not, where it belongs, where its package.json is
read_facts() {
  command -v "$BUN" >/dev/null || return 0
  facts="$("$BUN" --no-install "$here/facts.ts")" || stop "it can't be seen what is there."
}
fact() { awk -F'\t' -v name="$1" -v n="$2" '$1 == name { print $n; exit }' <<< "$facts"; }

since() { [[ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)" == "$1" ]]; } # <needed> <there>

# Ends with 0 only if the packages can really be used. Every other end is a no, also one by macOS.
loads() { # <name> [folder]
  if [[ "$1" == link ]]; then set -- link "$(fact comms 3)" ${2:+"$2"}; fi
  "$BUN" --no-install "$here/load.ts" "$@"
}
can_use() { # <name>: there, and for packages also usable
  [[ "$(fact "$1" 2)" == yes ]] || return 1
  case "$1" in link|speech) (loads "$1") >/dev/null 2>&1 || return 1 ;; esac
}
refused="the packages have the right checksums, but this Mac didn't let them run. Whoever manages this Mac decides about that; fetching them again doesn't help."

look() {
  local ok=1 version program one
  echo "This Mac"
  if [[ "$(uname -s) $(uname -m)" == "Darwin arm64" ]]; then echo "  ok       Apple chip"
  else echo "  MISSING  A Mac with an Apple chip: speech doesn't work without one"; fi
  version="$(/bin/sh "$here/../../hooks/check.sh" | sed -nE 's/.*"systemMessage":"([^"]*)".*/\1/p')"
  if [[ -z "$version" ]]; then echo "  ok       Bun $("$BUN" --version)"; else echo "  MISSING  $version"; ok=""; fi
  # The first one in the PATH. A session can have been started with another.
  if program="$(command -v claude)" && version="$(claude --version 2>/dev/null)"; then
    version="${version%% *}"
    # Before, it cuts off the end of the instructions that the call's tools give to the session.
    if since 2.1.296 "$version"; then echo "  ok       Claude Code $version ($program)"
    else echo "  old      Claude Code $version ($program): 2.1.296 or later is needed. If this session runs another one, that counts"; fi
  fi
  if command -v ollama >/dev/null; then
    # The program's own version. "ollama --version" asks a running server, which can be another one.
    version="$(ollama --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | tail -n 1 || true)"
    if since 0.40.9 "${version:-0}"; then echo "  ok       Ollama $version, which runs the voice"
    else echo "  old      Ollama ${version:-of an unknown version}: only from 0.40.9 on it can speak. Update it the way it was installed"; fi
  else echo "  MISSING  Ollama, only for the voice. MIT. From https://ollama.com/download, or: brew install ollama"; fi
  if [[ -n "$ok" ]]; then read_facts; fi
  if [[ -n "$ok" && "$(fact comms 2)" != yes ]]; then echo "  MISSING  The plugin agent-comms, from the same marketplace: the call needs it"; ok=""; fi
  [[ -n "$ok" ]] || { echo; echo "The parts can be looked at once that is there."; return; }

  echo
  echo "Parts"
  local missing=""
  part() { # <name> <text> <size> <licence> <source>
    if can_use "$1"; then echo "  ok       $1: $2"; return; fi
    if [[ "$(fact "$1" 2)" == yes ]]; then echo "  broken   $1: $2. They are there, but can't be loaded"
    else echo "  missing  $1: $2"; fi
    echo "             $3, $4"
    echo "             from $5"
    [[ "$1" == whisper ]] || missing="$missing $1"
  }
  local from; from="$(registry "")"
  part link "packages for the connection to the page. Nothing works without them" "4 packages, 10 MB" "MPL 2.0, MIT, Apache 2.0" "$from"
  part speech "packages for hearing" "4 packages, 13 MB" "MIT" "$from"
  part model "the model for hearing, English" "731,357,568 bytes" "NVIDIA Open Model License" "$MODEL_AT"
  part voice "the voice for replies, phonon" "112,906,867 bytes in 230 files" "Apache 2.0" "$VOICE_AT"
  part whisper "a second model for hearing, which is off. It also needs \"fallback\": \"whisper\" in $data/speech.json, and: brew install whisper-cpp" "487,614,201 bytes" "MIT" "$WHISPER_AT"
  # Its package comes with link, so before that there is nothing to try.
  local page=""
  if [[ "$missing" != *" link"* && -e "$(fact comms 3)/page/own.ts" ]]; then
    if (loads page "$(fact comms 3)") >/dev/null 2>&1; then echo "  ok       page: this Mac can build it"
    else page=1; echo "  broken   page: it can't be built on this Mac. Until that is repaired, the call needs another page, in the setting Address of the page"; fi
  fi
  echo
  local own; own="$(own_registries)"
  if [[ -n "$own" ]]; then
    echo "Some packages have a registry of their own in ~/.npmrc or ~/.bunfig.toml, and come from there:"
    while IFS= read -r one; do echo "  $one"; done <<< "$own"
  fi
  echo "The registry counts only for these packages. The models always come from Hugging Face and the voice from Ollama, or from files with --from."
  echo "Without model and voice the call works with typed words, and replies come as text."
  if [[ -n "$missing" ]]; then
    echo "Checksums: packages in the two bun.lock files, model $MODEL_SHA, whisper $WHISPER_SHA, voice by the name of each file."
    echo "Nothing was fetched. After a yes: setup.sh get$missing"
  elif [[ -z "$page" ]]; then echo "All is there."; fi
}

MODEL_AT="https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf/resolve/843b1b175ace04f5a89d379c79e2518c0d065b25/parakeet-unified-en-0.6b-Q8_0.gguf"
MODEL_SHA=4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795
WHISPER_AT="https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small.en.bin"
WHISPER_SHA=c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d
VOICE_AT="https://registry.ollama.ai/v2/library/phonon"

work="" server=""
clean() {
  if [[ -n "$server" ]]; then kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; fi
  if [[ -n "$work" ]]; then rm -rf "$work"; fi
}
trap clean EXIT
trap 'exit 130' INT TERM

copy() { cp -c "$1" "$2" 2>/dev/null || cp "$1" "$2"; }
fetch() { curl -fL --proto '=https' --proto-redir '=https' --no-progress-meter -o "$2" "$1" || stop "couldn't be fetched: $1. Nothing was kept."; }
beside() { # <where it will be>: a folder on the same disk, so that the last step is only a new name
  clean; server=""
  mkdir -p "$(dirname "$1")"
  # What a setup that was ended in the middle has left.
  find "$(dirname "$1")" -maxdepth 1 -type d -name 'part-setup-??????' -mmin +720 -exec rm -rf {} +
  work="$(mktemp -d "$(dirname "$1")/part-setup-XXXXXX")"
}

packages() { # <name>
  local to source address bun home="$HOME" config="${XDG_CONFIG_HOME:-$HOME}"
  to="$(fact "$1" 3)" source="$(fact "$1" 4)"
  beside "$to"
  if [[ -n "$from" ]]; then
    [[ -d "$from" ]] || stop "--from needs the folder with the .tgz files."
    "$BUN" --no-install "$here/from-folder.ts" "$from" > "$work/port" &
    server=$!
    for _ in {1..50}; do [[ -s "$work/port" ]] && break; sleep 0.1; done
    address="http://127.0.0.1:$(cat "$work/port")/"
    # Without the user's files: a registry set there for a group of packages would be asked instead.
    home="$work/none" config="$work/none"
    mkdir "$home"
  else
    address="$(registry "$given")"
    echo "$1: from $address"
    own_registries
  fi
  # The program itself: what stands for it in the PATH may need the user's home folder.
  bun="$("$BUN" --no-install -e 'console.log(process.execPath)')"
  mkdir "$work/new"
  cp "$source/package.json" "$source/bun.lock" "$work/new/"
  # An empty cache of its own: what lies in Bun's isn't compared with the checksums again.
  (cd "$work/new" || exit
    # The files come from this Mac. A registry may need the proxy.
    if [[ -n "$from" ]]; then unset {HTTP,HTTPS,ALL}_PROXY {http,https,all}_proxy {npm_config,NPM_CONFIG}_{proxy,https_proxy,PROXY,HTTPS_PROXY}; fi
    HOME="$home" XDG_CONFIG_HOME="$config" BUN_INSTALL_CACHE_DIR="$work/cache" "$bun" install --frozen-lockfile --production --ignore-scripts --linker hoisted --registry "$address" >&2) ||
    stop "$1: a package couldn't be fetched from $address, or its checksum was wrong. Nothing was kept."
  "$BUN" --no-install "$here/facts.ts" --check "$1" "$work/new" || stop "$1: the packages aren't complete. Nothing was kept."
  (loads "$1" "$work/new") || stop "$1: $refused Nothing was kept."
  rm -rf "$to"
  mv "$work/new" "$to"
  if [[ -n "$given" && -z "$from" ]]; then printf '%s\n' "$address" > "$kept"; fi
}

model() { # <name> <address> <checksum>
  local to one got; to="$(fact "$1" 3)"
  beside "$to"
  if [[ -n "$from" ]]; then
    one="$from"
    if [[ -d "$one" ]]; then one="$from/$(basename "$to")"; fi
    [[ -f "$one" ]] || stop "$1: there is no $one."
    copy "$one" "$work/file"
  else echo "$1: from $2"; fetch "$2" "$work/file"; fi
  got="$(shasum -a 256 "$work/file" | cut -d' ' -f1)"
  [[ "$got" == "$3" ]] || stop "$1: wrong checksum, $got instead of $3. Nothing was kept."
  mv -f "$work/file" "$to"
}

voice() {
  local voices listed part at one parts
  voices="$(fact voice 3)" listed="$(fact voice 4)"
  parts="$(awk -F'\t' '$1 == "part" { print $2 }' <<< "$facts")"
  beside "$voices/blobs"
  mkdir "$work/new"
  for part in $parts; do
    if [[ -n "$from" ]]; then
      one=""
      for at in "$from/$part" "$from/sha256-$part" "$from/blobs/sha256-$part"; do
        if [[ -f "$at" ]]; then one="$at"; break; fi
      done
      [[ -n "$one" ]] || stop "voice: a file is missing in $from: $part. Nothing was kept."
      copy "$one" "$work/new/sha256-$part"
    else
      printf 'url = "%s"\noutput = "%s"\n' "$VOICE_AT/blobs/sha256:$part" "$work/new/sha256-$part" >> "$work/addresses"
    fi
  done
  if [[ -z "$from" ]]; then
    echo "voice: from $VOICE_AT"
    curl -fL --proto '=https' --proto-redir '=https' --parallel --parallel-max 8 --no-progress-meter -K "$work/addresses" ||
      stop "voice: not all files could be fetched. Nothing was kept."
  fi
  (cd "$work/new" && for part in $parts; do echo "$part  sha256-$part"; done | shasum -a 256 -c --quiet >&2) ||
    stop "voice: a file is missing or has a wrong checksum. Nothing was kept."
  mkdir -p "$voices/blobs" "$(dirname "$listed")"
  mv -f "$work/new"/* "$voices/blobs/"
  # Last: Ollama knows the voice only by this list.
  cp "$here/phonon.json" "$work/list"
  mv -f "$work/list" "$listed"
}

# Whatever happens, `clean` takes the folder away again.
try() {
  local text="The meeting starts tomorrow morning in the large room." heard one same=0 hears=""
  local cli="$here/../../speech/cli.ts"
  if can_use speech && can_use model; then hears=1; fi
  if ! can_use voice; then
    [[ -n "$hears" ]] || stop "neither hearing nor the voice is there."
    echo "Only hearing is there. It can't be tried without the voice; the call shows it."
    return
  fi
  work="$(mktemp -d "${TMPDIR:-/tmp}/part-setup-XXXXXX")"
  "$BUN" --no-install "$cli" say --out "$work/try.wav" "$text" || stop "the voice didn't work."
  [[ -s "$work/try.wav" ]] || stop "the voice made no sound."
  if [[ -z "$hears" ]]; then echo "The voice works. Hearing isn't there."; return; fi
  heard="$("$BUN" --no-install "$cli" hear "$work/try.wav")" || stop "the voice works, hearing didn't."
  for one in meeting starts tomorrow morning large room; do
    if grep -qiw "$one" <<< "$heard"; then same=$((same + 1)); fi
  done
  [[ $same -ge 5 ]] || stop "the voice said \"$text\", and hearing understood \"$heard\"."
  echo "Hearing and the voice work."
}

if [[ $# == 0 ]]; then look; exit 0; fi
if [[ "$1" == without ]]; then
  shift
  [[ $# -gt 0 ]] || stop "without what? model or voice."
  for one in "$@"; do
    [[ "$one" == model || "$one" == voice ]] || stop "without $one isn't possible: only model or voice."
  done
  umask 077
  mkdir -p "$data"
  # What was declined before stays declined.
  declined="$({ cat "$data/setup-without" 2>/dev/null; printf '%s\n' "$@"; } | sort -u)"
  printf '%s\n' "$declined" > "$data/setup-without"
  echo "No reminder any more because of: $*. They can be fetched later all the same."
  exit 0
fi
if [[ "$1" == try && $# == 1 ]]; then read_facts; try; exit 0; fi
[[ "$1" == get && $# -ge 2 ]] || { sed -n 2,11p "$0"; exit 2; }
shift
from="" given="" wanted=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    link|speech|model|voice|whisper) wanted+=("$1"); shift ;;
    --registry) given="$(registry "${2:?Which address?}")"; shift 2 ;;
    --from) from="${2:?Which folder?}"; [[ -e "$from" ]] || stop "there is no $from."; from="$(cd "$(dirname "$from")" && pwd)/$(basename "$from")"; shift 2 ;;
    *) stop "unknown: $1. Nothing was fetched." ;;
  esac
done
[[ ${#wanted[@]} -gt 0 ]] || stop "which part? link, speech, model, voice or whisper."
[[ -z "$(/bin/sh "$here/../../hooks/check.sh")" ]] || stop "first Bun, see setup.sh."
umask 077
[[ -d "$data" ]] || mkdir -m 700 "$data"
read_facts
for one in "${wanted[@]}"; do
  [[ "$one" != link || "$(fact comms 2)" == yes ]] || stop "the plugin agent-comms isn't there."
  if can_use "$one"; then echo "$one: is there already"; continue; fi
  case "$one" in
    link|speech) packages "$one" ;;
    model) model model "$MODEL_AT" "$MODEL_SHA" ;;
    whisper) model whisper "$WHISPER_AT" "$WHISPER_SHA" ;;
    voice) voice ;;
  esac
  echo "$one: ready"
done
