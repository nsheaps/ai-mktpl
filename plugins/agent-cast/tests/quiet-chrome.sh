#!/bin/bash
# The real Chrome with one more feature off: announcing this Mac in the home network for WebRTC.
# With it off, Chrome makes no mDNS responder: third_party/blink/renderer/modules/peerconnection/
# peer_connection_dependency_factory.cc, read at 159.0.8154.113.
# Chrome only counts the last --disable-features, so the list is extended and not given twice.
# CHROME_WITHOUT names one option to leave out, for the counter-check.
found=
for option; do
  shift
  [ -n "$CHROME_WITHOUT" ] && [ "${option%%=*}" = "$CHROME_WITHOUT" ] && continue
  case $option in
    --disable-features=*) option="$option,WebRtcHideLocalIpsWithMdns" found=1 ;;
  esac
  set -- "$@" "$option"
done
[ -n "$found" ] || { echo "no --disable-features to extend" >&2; exit 1; }
exec "$REAL_CHROME" "$@"
