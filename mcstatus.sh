#!/usr/bin/env bash
# usage: mcstatus.sh <host>[:port]   (fully local: raw TCP Minecraft status ping, no external APIs)
# shortcut: no SRV lookup or JSON formatting without jq; upgrade if those are needed.
in=${1:?usage: $0 <host>[:port]}
host=${in%%:*}; port=25565; [[ $in == *:* ]] && port=${in##*:}
(( ${#host} < 100 )) || { echo "host too long"; exit 3; }

{ exec 3<>"/dev/tcp/$host/$port"; } 2>/dev/null || { echo "OFFLINE  $host:$port (connection failed)"; exit 1; }

hx() { printf '\\x%02x' "$@"; }
# handshake: id 0, protocol 765 (varint fd 05), host, port, next state 1; then status request
body="$(hx 0 253 5 ${#host})$host$(hx $((port>>8)) $((port&255)) 1)"
len=$(( 1 + 2 + 1 + ${#host} + 2 + 1 ))
printf "$(hx $len)$body$(hx 1 0)" >&3

json=$(LC_ALL=C timeout 4 bash -c '
  read_varint() {
    value=0
    for ((i=0; i<5; i++)); do
      byte=$(od -An -tu1 -N1) || return 1
      [[ -n $byte ]] || return 1
      (( value |= (byte & 127) << (7*i) ))
      (( byte & 128 )) || return 0
    done
    return 1
  }
  read_varint || exit 1
  (( value > 0 && value <= 1048576 )) || exit 1
  read_varint || exit 1
  (( value == 0 )) || exit 1
  read_varint || exit 1
  (( value > 0 && value <= 1048576 )) || exit 1
  data=$(dd bs="$value" count=1 iflag=fullblock status=none) || exit 1
  (( ${#data} == value )) || exit 1
  printf "%s" "$data"
' <&3)
read_status=$?
exec 3>&-
[[ $read_status == 0 && $json == *'{'* && $json == *'"version"'* ]] || { echo "PORT OPEN but no valid Minecraft status reply from $host:$port"; exit 2; }

echo "ONLINE   $host:$port"
if command -v jq >/dev/null; then
  # reply is prefixed by varint bytes; jq may choke on trailing/leading junk, so strip to the last }
  echo "${json%\}*}}" | jq -r '"Version: \(.version.name)\nPlayers: \(.players.online)/\(.players.max)\nMOTD:    \(.description | if type=="object" then .text // (.extra // [] | map(.text) | join("")) else . end)"' 2>/dev/null || echo "$json"
else
  echo "$json"
fi
