#!/usr/bin/env bash
# Runs the robot-side scripts against a fake robot filesystem built from the real Jibo files in tools/. No robot needed.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); TOOLS=$HERE/../tools
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
R=$T/root; mkdir -p "$R"/{etc/ssh,etc/init.d,usr/local/etc,var/etc,var/log/asr,var/run,tmp} "$T/bin"
cp "$TOOLS/Troposphere/include/root/etc/ssh/sshd_config" "$R/etc/ssh/"
cp "$TOOLS/Troposphere/include/root/etc/init.d/S12dns-prime" "$R/etc/init.d/"; chmod 755 "$R/etc/init.d/S12dns-prime"
cp "$TOOLS/JiboOs/V3.1/build/usr/local/etc/jibo-asr-service.json" "$R/usr/local/etc/"
echo "PermitRootLogin yes" >> "$R/etc/ssh/sshd_config"   # duplicate to prove de-duplication
touch "$R/var/log/asr/old.pcm"
sh -c "trap 'echo HUP >> $T/hup' HUP; while :; do sleep 1; done" & DUMMY=$!; echo $DUMMY > "$R/var/run/sshd.pid"
trap 'kill $DUMMY 2>/dev/null; rm -rf "$T"' EXIT

# stubs: record what would run on the robot
for c in jibo-mount mount iptables ip6tables; do printf '#!/bin/sh\necho "%s $*" >> "%s/calls"\n' "$c" "$T" > "$T/bin/$c"; done
printf '#!/bin/sh\n[ "$1" = -t ] && exit ${SSHD_FAIL:-0}\n' > "$T/bin/sshd"
# BSD sed (macOS) needs an argument after -i; BusyBox/GNU don't
[ "$(uname)" = Darwin ] && printf '#!/bin/bash\nif [ "$1" = -i ]; then shift; exec /usr/bin/sed -i "" "$@"; fi\nexec /usr/bin/sed "$@"\n' > "$T/bin/sed"
chmod +x "$T"/bin/*
export PATH="$T/bin:$PATH" ROOT=$R

fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }

sh "$HERE/robot/harden-robot.sh" 10.9.9.2 > "$T/out" || { cat "$T/out"; fail "harden-robot.sh exited non-zero"; }
C=$R/etc/ssh/sshd_config A=$R/usr/local/etc/jibo-asr-service.json
[ "$(grep -c '^PermitRootLogin' "$C")" = 1 ] && grep -q '^PermitRootLogin without-password' "$C" || fail "PermitRootLogin"
grep -q '^PasswordAuthentication no' "$C" && grep -q '^GatewayPorts no' "$C" && grep -q '^HostKey /var/etc/ssh/ssh_host_ed25519_key' "$C" || fail sshd_config
sleep 1.5; grep -q HUP "$T/hup" || fail "sshd not reloaded"; ok "sshd: key-only, reloaded without dropping sessions"
for k in log_audio log_text post_to_performance_service; do grep -q "\"$k\"[[:space:]]*:[[:space:]]*false" "$A" || fail "$k"; done
grep -q '"log_server_url" : "http://127.0.0.1:9/"' "$A" || fail log_server_url
python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$A" || fail "ASR config no longer valid JSON"
[ -f "$A.orig" ] && [ -f "$R/var/log/asr/old.pcm" ] || fail "orig/asr logs"; ok "ASR: logging + uploads off, still valid JSON, old logs kept by default"
[ ! -x "$R/etc/init.d/S12dns-prime" ] || fail dns; ok "DNS priming disabled"
F=$R/etc/init.d/S22jibo-firewall
[ -f "$F" ] && [ ! -x "$F" ] && grep -q 'BOX_IP=10.9.9.2' "$R/var/etc/jibo-firewall.conf" || fail firewall-install; ok "firewall installed, not yet enabled at boot"

cp "$C" "$T/c1"; chmod 755 "$F"; sh "$HERE/robot/harden-robot.sh" 10.9.9.2 --wipe-asr-logs > "$T/out2"
[ -x "$F" ] || fail "rerun disabled a confirmed firewall"
[ ! -f "$R/var/log/asr/old.pcm" ] || fail wipe
cmp -s "$C" "$T/c1" && [ "$(grep -c '^PasswordAuthentication' "$C")" = 1 ] || fail idempotent; ok "rerun: idempotent, keeps firewall enabled, --wipe-asr-logs deletes"

cp "$C.orig" "$C"; if SSHD_FAIL=1 sh "$HERE/robot/harden-robot.sh" 10.9.9.2 > /dev/null 2>&1; then fail "bad sshd config accepted"; fi
cmp -s "$C" "$C.orig" || fail "invalid sshd config not restored"; ok "invalid sshd config is rolled back"

: > "$T/calls"; JIBO_FW_CONF=$R/var/etc/jibo-firewall.conf sh "$HERE/robot/S22jibo-firewall" start > /dev/null
for rule in "iptables -A INPUT -p tcp -s 10.9.9.2 --dport 22 -j ACCEPT" "iptables -P INPUT DROP" "iptables -P OUTPUT DROP" "ip6tables -P INPUT DROP" "ip6tables -N DYNAMIC_ACCESS"; do
    grep -qF "$rule" "$T/calls" || fail "missing: $rule"; done
grep -q -- '--dport 22 -j ACCEPT' <(grep -v -- '-s 10.9.9.2' "$T/calls") && fail "ssh open to everyone"
[ "$(tail -1 "$T/calls")" = "ip6tables -P FORWARD DROP" ] || fail "policies must be set last"; ok "firewall: ssh from box only, default drop in and out, IPv6 closed"
echo "all passed"
