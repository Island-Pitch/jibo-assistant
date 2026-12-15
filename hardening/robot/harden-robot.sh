#!/bin/sh
# Runs ON JIBO as root (bringup.sh copies it to /tmp and runs it). BusyBox sh; plain BRE sed only.
#   harden-robot.sh BOX_IP [--wipe-asr-logs]
# Idempotent: safe to run again. Originals are kept once as *.orig.
# ROOT is only for tests on another machine; on the robot it is empty.
set -e
BOX_IP=$1
WIPE=$2
R=${ROOT:-}
export PATH="$PATH:/usr/sbin:/sbin"
[ -n "$BOX_IP" ] || { echo "usage: $0 BOX_IP [--wipe-asr-logs]" >&2; exit 1; }

say() { echo "== $*"; }
keep_orig() { [ -f "$1.orig" ] || cp -p "$1" "$1.orig"; }

say "making filesystems writable"
jibo-mount --rw || true
for d in /etc /usr/local; do
    if touch "$R$d/.rwtest" 2>/dev/null; then rm -f "$R$d/.rwtest"; else mount -o remount,rw "$d"; fi
done

# ---- sshd: keys only ----
say "sshd: key-only login"
C=$R/etc/ssh/sshd_config
keep_orig "$C"
set_opt() { sed -i "/^[#[:space:]]*$1[[:space:]]/d" "$C"; echo "$1 $2" >> "$C"; }
set_opt PermitRootLogin without-password      # = prohibit-password; old name works on old and new OpenSSH
set_opt PasswordAuthentication no
set_opt ChallengeResponseAuthentication no
set_opt PermitEmptyPasswords no
set_opt X11Forwarding no
set_opt AllowAgentForwarding no
set_opt PermitTunnel no
set_opt GatewayPorts no                        # the brain tunnel can only bind robot loopback
set_opt ClientAliveInterval 15                 # free port 8020 quickly when the box's tunnel dies
set_opt ClientAliveCountMax 3
if sshd -t -f "$C"; then
    [ -f "$R/var/run/sshd.pid" ] && kill -HUP "$(cat "$R/var/run/sshd.pid")"   # reload; open sessions survive
else
    cp -p "$C.orig" "$C"; echo "sshd config invalid: restored original" >&2; exit 1
fi

# ---- ASR: stop recording and uploading speech ----
say "ASR: audio/text logging and uploads off"
A=$R/usr/local/etc/jibo-asr-service.json
keep_orig "$A"
for k in log_audio log_text post_to_performance_service; do
    sed -i "s/\"$k\"\([[:space:]]*:[[:space:]]*\)true/\"$k\"\1false/" "$A"
done
sed -i 's#"log_server_url"\([[:space:]]*:[[:space:]]*\)"[^"]*"#"log_server_url"\1"http://127.0.0.1:9/"#' "$A"
if grep -q '"log_audio"[[:space:]]*:[[:space:]]*true' "$A"; then echo "ASR edit failed" >&2; exit 1; fi
if [ -d "$R/var/log/asr" ]; then
    n=$(find "$R/var/log/asr" -type f | wc -l)
    if [ "$WIPE" = "--wipe-asr-logs" ]; then
        rm -rf "$R/var/log/asr/"*; say "deleted $n old ASR log/audio files"
    else
        say "$n old ASR log/audio files remain in /var/log/asr (rerun with --wipe-asr-logs to delete)"
    fi
fi

# ---- DNS: no hard-wired Google DNS ----
say "DNS: Google DNS priming off"
[ -f "$R/etc/init.d/S12dns-prime" ] && chmod 644 "$R/etc/init.d/S12dns-prime"

# ---- firewall: installed but not enabled at boot until confirmed ----
say "firewall: installing (box $BOX_IP)"
echo "BOX_IP=$BOX_IP" > "$R/var/etc/jibo-firewall.conf"
F=$R/etc/init.d/S22jibo-firewall
mode=644; [ -x "$F" ] && mode=755          # keep it enabled if a previous run was confirmed
cp "$(dirname "$0")/S22jibo-firewall" "$F" && chmod $mode "$F"

sync
say "done. Next: sh /etc/init.d/S22jibo-firewall try   (then confirm from a new session)"
