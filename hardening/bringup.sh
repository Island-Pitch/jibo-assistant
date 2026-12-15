#!/usr/bin/env bash
# Bring-up hardening, run ON THE BOX as your admin user, after Jibo is in int-developer mode on the isolated Wi-Fi.
#   ./bringup.sh JIBO_IP [--wipe-asr-logs]
# You type Jibo's default root password ("jibo") once; after this run password login is gone.
# Steps: pin host key → config snapshot → install keys → harden (sshd, ASR logging, DNS) → firewall try/confirm → reboot check.
set -euo pipefail
JIBO_IP=${1:?usage: $0 JIBO_IP [--wipe-asr-logs]}
WIPE=${2:-}
HERE=$(cd "$(dirname "$0")" && pwd)
BACKUP_DIR=${BACKUP_DIR:-/srv/jibo/backups}
TUNNEL_PUB=/etc/jibo-brain/jibo_ed25519.pub
KH=$HOME/.ssh/known_hosts_jibo
BOX_IP=$(ip -4 route get "$JIBO_IP" | sed -n 's/.* src \([0-9.]*\).*/\1/p')

step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
die() { echo "ERROR: $*" >&2; exit 1; }
SSH_OPTS=(-o HostKeyAlias=jibo -o UserKnownHostsFile="$KH" -o StrictHostKeyChecking=yes
          -o ControlMaster=auto -o ControlPath="$HOME/.ssh/cm-jibo-%C" -o ControlPersist=300)
j() { ssh "${SSH_OPTS[@]}" "root@$JIBO_IP" "$@"; }
key_only() { ssh -o HostKeyAlias=jibo -o UserKnownHostsFile="$KH" -o StrictHostKeyChecking=yes \
                 -o BatchMode=yes -o ConnectTimeout=8 -o ControlPath=none "root@$JIBO_IP" "$@"; }

[ -n "$BOX_IP" ] || die "can't find this box's address towards $JIBO_IP"
[ -f "$HOME/.ssh/id_ed25519.pub" ] || ssh-keygen -t ed25519 -N '' -C "jibo-admin@$(hostname)" -f "$HOME/.ssh/id_ed25519"
sudo test -f "$TUNNEL_PUB" || die "no tunnel key yet: create it first (brain/README.md)"
echo "Jibo $JIBO_IP, box $BOX_IP"

step "1. Pin Jibo's host key"
ssh-keyscan -t ed25519 "$JIBO_IP" 2>/dev/null | sed 's/^[^ ]*/jibo/' > "$KH.new"
[ -s "$KH.new" ] || die "no ed25519 host key from $JIBO_IP (is sshd running?)"
if [ -f "$KH" ] && ! cmp -s "$KH" "$KH.new"; then
    die "Jibo's host key CHANGED since it was pinned. Restored from backup? Check, then delete $KH to re-pin."
fi
mv "$KH.new" "$KH"
ssh-keygen -lf "$KH"
sudo install -o jibo -g jibo -m 600 "$KH" /etc/jibo-brain/known_hosts

step "2. Config snapshot (password: jibo)"
# ponytail: open the shared connection up front with -f, so it detaches from stdout;
# otherwise the first j inside a pipe or $(...) becomes the master and holds that pipe open forever.
ssh "${SSH_OPTS[@]}" -fN "root@$JIBO_IP" </dev/null >/dev/null || die "can't log in to Jibo (password is jibo)"
# /srv/jibo is jibo:700, so write through sudo
sudo install -d -o jibo -g jibo -m 700 "$BACKUP_DIR"
SNAP=$BACKUP_DIR/jibo-config-$(date +%Y%m%d-%H%M%S).tgz
j 'tar czf - /var/jibo /var/etc /usr/local/etc /etc/ssh /etc/init.d 2>/dev/null' | sudo tee "$SNAP" >/dev/null
sudo gzip -t "$SNAP" && [ "$(sudo stat -c %s "$SNAP")" -gt 1000 ] || die "snapshot looks broken: $SNAP"
sudo sha256sum "$SNAP" | sudo tee "$SNAP.sha256" >/dev/null
sudo chown jibo:jibo "$SNAP" "$SNAP.sha256"
echo "saved $SNAP"

step "3. Install keys (admin: full access; tunnel: port-forward only)"
# version from the SSH greeting: old sshd has no -V
VER=$(timeout 5 bash -c "exec 3<>/dev/tcp/$JIBO_IP/22; head -1 <&3" 2>/dev/null | grep -o 'OpenSSH_[0-9]*\.[0-9]*' | head -1 | tr -dc '0-9.' || true)
[ -n "$VER" ] || VER=0.0
N=$(( ${VER%%.*} * 100 + ${VER#*.} ))
if   [ "$N" -ge 708 ]; then OPTS='restrict,port-forwarding,permitlisten="127.0.0.1:8020"'
elif [ "$N" -ge 702 ]; then OPTS='restrict,port-forwarding'
else                        OPTS='no-pty,no-agent-forwarding,no-X11-forwarding,command="/bin/false"'
fi
echo "robot OpenSSH $VER → tunnel key options: $OPTS"
{ cat "$HOME/.ssh/id_ed25519.pub"; echo "$OPTS $(sudo cat "$TUNNEL_PUB")"; } | j '
    jibo-mount --rw >/dev/null 2>&1 || true
    h=$(awk -F: "\$1==\"root\"{print \$6}" /etc/passwd); mkdir -p "$h/.ssh"; chmod 700 "$h/.ssh"
    f="$h/.ssh/authorized_keys"
    [ -s "$f" ] && { echo "replacing existing keys:"; cut -c1-60 "$f"; }
    cat > "$f"; chmod 600 "$f"; echo "keys written to $f"'
key_only true || die "admin key login failed; password login is still on, nothing else was changed"

step "4. Harden sshd, ASR logging, DNS; install firewall"
tar cf - -C "$HERE/robot" . | key_only 'rm -rf /tmp/jh && mkdir /tmp/jh && tar xf - -C /tmp/jh'
key_only "sh /tmp/jh/harden-robot.sh $BOX_IP $WIPE"
ssh -O exit -o ControlPath="$HOME/.ssh/cm-jibo-%C" "root@$JIBO_IP" 2>/dev/null || true
out=$(ssh -o HostKeyAlias=jibo -o UserKnownHostsFile="$KH" -o PubkeyAuthentication=no -o BatchMode=yes \
          -o ControlPath=none "root@$JIBO_IP" true 2>&1 || true)
grep -q '(publickey)' <<< "$out" || die "password login still offered: $out"
echo "password login: off"

step "5. Firewall: try, then confirm from a fresh connection"
key_only 'sh /etc/init.d/S22jibo-firewall try'
sleep 2
if key_only 'sh /etc/init.d/S22jibo-firewall confirm'; then
    echo "firewall: locked and enabled at boot"
else
    die "couldn't reconnect through the firewall; it reverts by itself within 2 minutes"
fi

step "6. Reboot check"
read -r -p "Reboot Jibo now to check everything survives a restart? [y/N] " a
if [ "$a" = y ]; then
    key_only reboot || true
    sleep 30
    for _ in $(seq 30); do key_only true 2>/dev/null && break; sleep 5; done
    key_only '
        iptables -S | grep -q -- "-P INPUT DROP" && echo "firewall: active" || echo "FIREWALL NOT ACTIVE"
        grep -q "\"log_audio\"[[:space:]]*:[[:space:]]*false" /usr/local/etc/jibo-asr-service.json && echo "asr logging: off" || echo "ASR LOGGING STILL ON"
        h=$(awk -F: "\$1==\"root\"{print \$6}" /etc/passwd); [ -s "$h/.ssh/authorized_keys" ] && echo "keys: persisted" || echo "KEYS LOST"'
fi

cat <<EOF

Done. Still to do by hand:
  - From ANOTHER device on Jibo's network (not this box):  nmap -Pn -p- $JIBO_IP   → expect every port filtered
  - Start the tunnel:  sudo systemctl enable --now jibo-tunnel
  - Undo everything:   restore $SNAP (wiki/02, layer 3)
EOF
