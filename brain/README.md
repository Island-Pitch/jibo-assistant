# The brain (runs on your box)

Node 22.5 or newer, one dependency (included), nothing to build. It listens on `127.0.0.1` only. Jibo reaches it through the SSH tunnel.

**Try it without a robot**

```bash
npm install && npm test            # no model needed
LLM_URL=http://127.0.0.1:11434/v1 LLM_MODEL=<a model that can call tools> npm start
npm run sim                        # in another terminal: chat as a pretend Jibo
```

**Install it.** Adjust to your box; every path is also in `deploy/`.

1. Make a `jibo` user, put this folder in `/opt/jibo-brain`, and run `npm ci --omit=dev` there.
2. Make an **encrypted** volume and mount it at `/srv/jibo`, owned by `jibo`, mode 700. The service refuses to start without it, so Jibo's memory never lands on a plain disk. `deploy/jibo-unlock` reopens a LUKS file at `/srv/jibo.luks` after a reboot.
3. Copy `deploy/jibo-brain.env.example` to `/opt/jibo-brain/.env` (mode 600) and fill it in.
4. Make the tunnel key: `sudo -u jibo ssh-keygen -t ed25519 -f /etc/jibo-brain/jibo_ed25519`. Put `JIBO_IP=<robot address>` in `/etc/jibo-brain/tunnel.env`.
5. Install both `.service` files. Run [`hardening/bringup.sh`](../hardening/README.md), which puts the keys on Jibo, then start `jibo-brain` and `jibo-tunnel`.

**Tell him who you are**

```bash
node people.js list
node people.js add <id from the brain's log> Sam known     # or owner
node people.js allow <tool> <guest|known|owner|confirm>
```

**Give him a new skill:** `addTool(definition, handler, { level, confirmPrompt })` in `tools.js`. New tools are owner-only until you say otherwise. Use `confirm` for anything you'd regret.

`persona.md` is who he is. [PROTOCOL.md](PROTOCOL.md) is how the two halves talk.
