#!/bin/sh
# Descriptor 3 belongs to the server. EOF wakes this supervisor even after SIGKILL.
ulimit -c 0
exec 4<&0
/usr/bin/env -i "$@" <&4 3<&- 4<&- &
child=$!
exec 0<&- 1>&- 2>&- 4<&-
IFS= read -r unused <&3
kill -KILL "$child" 2>/dev/null
wait "$child"
