# jibo-assistant

*by [Island Pitch](https://islandpitch.com)*

**His cloud died. His character didn't. We gave Jibo a new brain that never
leaves the building.** Jibo was a social robot with a voice, a face and some
very good dance moves, until the servers he depended on were switched off. Here
he hears, thinks and remembers on a computer you own.

IP Bot is the [Island Pitch](https://islandpitch.com) crew's automation
watchdog. It fights **The Mundane** from the service desk
([done-with-receipts](https://github.com/Island-Pitch/done-with-receipts) is how).
Jibo fights it from the *actual* desk: timers, reminders, a quick answer, a fun
fact about octopuses, and a silly dance when the day needs one.

This repo is how he works: a **skill** that runs on the robot, a **brain** that
runs on your own box, **one encrypted link** between them, and the **lock-down
scripts** that keep everyone else out.

> **Before you start**
> - **Who it's for:** people with a Jibo on a shelf, and anyone building a
>   voice assistant that keeps its mouth shut about what it hears.
> - **What it needs to run for real:** a Jibo in developer mode, a Linux box that
>   can run a chat model and Whisper behind an OpenAI-compatible API, and Node 22.
>   `npm test` needs none of them.
> - **Where your voice goes:** from Jibo to your box, after "Hey Jibo" and for
>   a few seconds after he answers. Photos too, and only when the owner asks him to
>   look at something. Nowhere else.
> - **Back him up first.** Opening a Jibo means writing to his storage. Make a full
>   backup and check it before you change anything. You do this at your own risk.
> - **Status:** it runs on one robot, ours. A reference, maintained best-effort.
>   Not a product, and not affiliated with Jibo, Inc.

**See it work in about 20 seconds. No robot, no model, no accounts:**

```bash
cd brain && npm install && npm test
```

A pretend Jibo talks to the real brain. You'll see a guest refused the owner's
things, a "yes" from the wrong person rejected, privacy mode turning audio away,
and a reminder that keeps its details to itself while other people are around.

## If any of this sounds familiar

- You own a lovely gadget that became a paperweight when its company closed.
- You'd like a voice assistant, but not a microphone with somebody else's cloud on the end.
- Your smart speaker will tell anyone in the room what's on your calendar.
- It answers the television.
- It's clever, and it has the personality of a thermostat.

We've fixed four of those. The television is still winning the odd round.

## What this is

A private assistant in a body that already had charm, built on one rule:
**keep the robot a robot.** His wake word, his reflexes, his face and voice
recognition and his own voice all stay on board. The box does only what he can't:
turn speech into text, think, and remember.

So he can turn toward you, purr when you pat his head and run a timer without
waiting for anyone's computer, including yours.

## How this differs from the usual assistant

| The usual assistant | This one | Why you care |
|---|---|---|
| Your voice goes to a company | Your voice goes to **your box**, over one encrypted link. Jibo's firewall lets nothing else out | Nobody can switch him off again |
| Trusts the home network | Treats the home network as **hostile**. One port open, to one machine, by key only | The weakest gadget on your Wi-Fi isn't a way in |
| One account for the whole room | **Guest, known and owner.** Owner needs a matching voice *and* a matching face | A visitor can ask for a dance, not for your reminders |
| "Never reveal private data" in the prompt | The model is **never given** the owner's memories or tools when someone else is talking, and the code checks again | You can't sweet-talk a secret out of something that doesn't have it |
| Does it, then tells you | Skills you mark as risky **ask out loud first**, then wait for a head touch or a spoken yes | A misheard word doesn't unlock the door |
| A mute button in an app | **Hold his head** to turn privacy on or off. Once it's on, speech can't turn it off | Nothing is listening, so nothing can be fooled |
| Goes silent when the server is slow | Reacts first, answers second | He feels alive instead of buffering |

## What it's not

Not firmware, and not a way to open a Jibo. The
[Jibo Revival Group](https://github.com/Jibo-Revival-Group) built those tools, and
their [guide](https://jibo.guide) is where to start. If you just want him talking
again this weekend, look at their hosted servers first. This is for people who
want the whole brain under their own roof.

It also isn't finished. The [status table](#status-of-the-parts) is honest about that.

```
┌────────────────── JIBO ──────────────────┐            ┌───────────── YOUR BOX ─────────────┐
│ skill/jibo-agent                         │            │ brain/                             │
│  "Hey Jibo" · who's speaking · faces     │            │  speech to text   (Whisper)        │
│  his voice · animations · pictures       │ ◄── SSH ──►│  thinking         (a local model)  │
│  petting · pick-up · timers              │   tunnel   │  memory · reminders                │
│  hardening/: nothing else in or out      │            │  who may do what                   │
└──────────────────────────────────────────┘            └────────────────────────────────────┘
        stays a robot if the box is off                      nothing here needs the internet
```

## The five ideas

1. **Keep the robot a robot.** No AI models were added to Jibo. He's a decade-old
   computer with a wonderful body, so he does the body things.
2. **React now, answer later.** He looks, tilts or lights up the moment he hears
   you. The words can take another second.
3. **Permissions live in code.** Every tool has a level. The prompt is for
   manners, not for security.
4. **Privacy you can touch.** A hand on his head beats a setting in a menu.
5. **The character comes first.** Short answers, a gesture with most of them, and
   three different purrs. The personality is the original team's work, and
   we left it alone.

## Where to read next

| You want | Read |
|---|---|
| What's inside a Jibo, and what he can do | [wiki/01](wiki/01-hardware-and-os.md), [wiki/09](wiki/09-physical-capabilities.md) |
| Backing him up and getting in | [wiki/02](wiki/02-modding-and-backup.md), then [jibo.guide](https://jibo.guide) |
| How the robot and the brain share the work | [wiki/05](wiki/05-assistant-design.md) |
| Locking him down, and what's still open | [SECURITY.md](SECURITY.md), [hardening/](hardening/README.md) |
| What living with him should feel like | [wiki/10](wiki/10-experience.md) |
| The messages between the two halves | [brain/PROTOCOL.md](brain/PROTOCOL.md) |
| Installing the skill on the robot | [skill/jibo-agent/](skill/jibo-agent/README.md) |
| **Whose work this stands on** | **[CREDITS.md](CREDITS.md)** |

## Repo map

```
skill/jibo-agent/     runs on Jibo: listening, reacting, speaking, pictures, privacy
brain/                runs on your box: Node 22, one dependency, included
  server.js           conversations, greetings, reminders
  hub.js              answers Jibo's own listening system and hands his audio to Whisper
  tools.js            what he can do, and who may ask for it (add yours with addTool)
  persona.md          who he is, in plain English. Edit this first
  test/               the pretend Jibo
hardening/            firewall and SSH lock-down, with an automatic way back if it goes wrong
wiki/                 everything we learned about the robot
```

## Status of the parts

| Part | Today |
|---|---|
| Conversation, follow-up questions, his voice and gestures | **works** on our robot |
| Voice and face recognition, guest / known / owner | **works**. Not tested against a photo or a recording of the owner |
| Privacy mode | **works** with the box on. Still to check with the box off |
| Dances, coin flips, petting, pictures, noticing he's been picked up | **works** |
| Firewall, key-only SSH, the tunnel | **works**. A scan from another machine found nothing open |
| Reminders | **built and tested**. We haven't lived with them yet |
| Asking before a risky action | **built and tested** in code. No risky skills ship here |
| Ignoring the television | **better, not solved** |
| Photos ("what am I holding?"), looking left or right on request | **built**, not proven on the robot |
| Calendar and other connected data | **not yet** |

## Credits

None of this starts without the people who got there first: the
[Jibo Revival Group](https://github.com/Jibo-Revival-Group), above all the Jibo
DFU Mod Toolkit, OpenJibo, Jibo-llm and JiboOs, and the security researchers
who found the way in. [CREDITS.md](CREDITS.md) says exactly what we used, adapted
and learned from each. And thank you to the original Jibo team, who made a robot
worth saving.

The code was written with [Claude Code](https://claude.com/claude-code). The
decisions, the testing and all of the head-patting were human.

## License

[Apache-2.0](LICENSE) for our code. Other people's work keeps its own terms, listed
in [CREDITS.md](CREDITS.md). Take the shape, make it yours, do cool things with it.

Built by IP Bot, Jibo and the Island Pitch crew.
**Do Cool Things the Right Way!®** **#AutomateThis!**
