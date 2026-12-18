#!/usr/bin/env bash
# usage: mcstatus.sh <host>[:port]   (fully local: raw TCP Minecraft status ping, no external APIs)
# shortcut: one dd read (64K), no SRV lookup, no json fallback without jq; upgrade if a server splits its reply or uses SRV.
in=${1:?usage: $0 <host>[:port]}
host=${in%%:*}; port=25565; [[ $in == *:* ]] && port=${in##*:}
(( ${#host} < 100 )) || { echo "host too long"; exit 3; }

{ exec 3<>"/dev/tcp/$host/$port"; } 2>/dev/null || { echo "OFFLINE  $host:$port (connection failed)"; exit 1; }

hx() { printf '\\x%02x' "$@"; }
# handshake: id 0, protocol 765 (varint fd 05), host, port, next state 1; then status request
body="$(hx 0 253 5 ${#host})$host$(hx $((port>>8)) $((port&255)) 1)"
len=$(( 1 + 2 + 1 + ${#host} + 2 + 1 ))
printf "$(hx $len)$body$(hx 1 0)" >&3

resp=$(timeout 4 dd bs=65536 count=1 status=none <&3 | tr -d '\0')
exec 3>&-
json=${resp#*\{}
[[ $resp == *'{'* && $json == *'"version"'* ]] || { echo "PORT OPEN but no valid Minecraft status reply from $host:$port"; exit 2; }
json="{$json"

echo "ONLINE   $host:$port"
if command -v jq >/dev/null; then
  # reply is prefixed by varint bytes; jq may choke on trailing/leading junk, so strip to the last }
  echo "${json%\}*}}" | jq -r '"Version: \(.version.name)\nPlayers: \(.players.online)/\(.players.max)\nMOTD:    \(.description | if type=="object" then .text // (.extra // [] | map(.text) | join("")) else . end)"' 2>/dev/null || echo "$json"
else
  echo "$json"
fi
