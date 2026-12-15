#!/bin/sh
# Downloads the two community repos hardening/test.sh uses as its fake robot. Other people's code: read it, don't run it blindly.
#   tools/fetch.sh [more repo names from github.com/Jibo-Revival-Group ...]
set -e
cd "$(dirname "$0")"
for r in Troposphere JiboOs "$@"; do
  [ -d "$r" ] || git clone --depth 1 "https://github.com/Jibo-Revival-Group/$r.git" "$r"
done
