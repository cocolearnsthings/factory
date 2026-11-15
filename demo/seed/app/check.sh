#!/bin/sh
set -eu
cd "$(dirname "$0")"
actual=$(sh greet.sh)
if [ "$actual" != "hello" ]; then
  echo "check: greet.sh printed '$actual'. It must print 'hello'." >&2
  exit 1
fi
echo "check: ok"
