# Security

## Reporting a vulnerability

Please report privately through GitHub: the **Security** tab of this repository,
then **Report a vulnerability**. Don't open a public issue for anything that
could help someone listen to, watch or command a robot in somebody's home.

This is a reference implementation maintained best-effort. We'll tell you plainly
whether and when we expect to fix something. There is no bug bounty.

## The threat model in one paragraph

Jibo has six microphones and two cameras, runs software nobody patches any more,
and stands in the middle of your life. So **the home network is treated as
hostile**. Nothing on it should be able to hear, see or command Jibo except your
box, and Jibo should be able to reach nothing except your box.

## What protects you

| Layer | What it does | Where |
|---|---|---|
| **Firewall on the robot** | Drops everything in and out, except SSH from one address, replies, and address renewal | `hardening/robot/S22jibo-firewall` |
| **Keys only** | Password login is turned off. Developer mode starts with a well-known root password and the original firewall off, so run `bringup.sh` right away | `hardening/` |
| **One link** | The box opens an SSH tunnel to a pinned host key. The tunnel's key can forward one port and nothing else, on an SSH version that supports the limit | `brain/deploy/jibo-tunnel.service` |
| **Local only** | The brain listens on `127.0.0.1`, refuses `:cloud` models and `auto`, and its service may only talk to the box itself | `brain/server.js`, `brain/deploy/jibo-brain.service` |
| **Access levels** | Owner needs a confident voice match and a separate face match. The model isn't given what the speaker may not have, and every tool call is checked again | `brain/tools.js` |
| **Asking first** | A tool set to `confirm` waits for a head touch with an owner in view, or a yes from the verified owner. The question is worded by code, never by the model | `brain/tools.js` |
| **Privacy mode** | Only the wake word is matched, on the robot. The brain also refuses audio unless the robot says privacy is off. Only a hand on his head ends it | both halves |
| **Memory** | The service won't start unless `/srv/jibo` is mounted. Making that an encrypted volume is up to you | `brain/deploy/` |
| **Logs** | Counts and timings, not your words. Names of people greeted, and their ID numbers, do appear | `brain/server.js` |

## What is still open

We'd rather you read this here than find it out.

1. **A photo or a recording might fool him.** We haven't tested it. Don't put
   anything that matters behind recognition alone; use `confirm`.
2. **Jibo's own software still logs the text of what he hears**, unencrypted, on the
   robot. It isn't sent anywhere, but anyone who gets into the robot can read it.
3. **Anyone with root on the box** can read his memory while it's unlocked.
4. **If the firewall has no box address set**, it allows SSH (keys only) from any
   machine on the network. `bringup.sh` sets it for you.
5. **The television.** In the seconds after an answer he can take it for a person.
   If the owner has just spoken, those seconds may still count as the owner. One more
   reason to use `confirm` for anything risky.
6. **His old software has known holes** that will never be fixed. A separate network
   with no internet access is still a good idea.
7. **His backups are secrets.** They hold his identity and people's voice and face
   data. Encrypt them, and never share an image of a robot.
