# 10 · The experience, moment by moment

What it should **feel like** to live with Jibo. This is the page that turned a speaker with a face back into a character.

- **Jibo reacts instantly; the box answers later.** Anything that has to feel alive happens on the robot, in under 300 ms.
- **The eye is the character.** Information shares the screen with it, and doesn't replace it.
- **Calm, not needy.** He speaks when it matters and doesn't hold a conversation open for its own sake.
- **Never silent without a reason.** Every input gets some acknowledgement, even "Sorry?".

| Moment | What it should feel like | What we built |
|---|---|---|
| "Hey Jibo" | He turns to you. You know he heard | His own software turns him; a small "notice" of the eye, and a blue ring |
| He didn't catch it | Puzzled, not broken | A curious head tilt, "Sorry?", and one more listen |
| Thinking | No dead air | A thinking look the moment you stop, until the first sentence arrives |
| The answer | Short, in character, moving as he talks | Sentence by sentence, usually with one gesture |
| A picture is worth it | You say "pizza", there's pizza | Pictures for everyday words, held until he finishes talking. Pausing them was wrong: somebody noticed the turtle was supposed to move. Now it does |
| Details to look at | A card by the eye, not over it | Bottom third of the screen only, gone after 25 s |
| After he answers | "Tell me another one" just works | He listens for a few seconds, unless you were saying goodbye. This is also how the television gets in |
| Interrupting | He stops gracefully | "Hey Jibo" or a tap on the head; a small "oh!" |
| Petting | Happy, never cut off | He leans into your hand and purrs, one of three purrs. It started as a beep. Nobody liked the beep |
| Walking in | "Welcome back!", occasionally | Only people he knows, only after two hours away, never at night |
| Around the house | Present, not busy | He glances at voices, snaps and movement. Dark room: quieter voice, dimmer ring |
| Picked up | "Whoa!" | Once per lift, and not because of his own dancing |
| Timer | You can see it coming | Counts down on screen, returns for the last minute |
| Reminder | Discreet | If anyone else is around he only says he has one for you |
| The box is off | Sleepy, not dead | "My brain's napping." Timers and reactions still work |
| Privacy | Unmistakable | He says so, yawns and falls asleep: eye closed and slowly breathing, dim red ring. A hand on his head for three seconds wakes him. His "nap" setting alone left the eye open; it takes his original sleep animations |

## Things to know about an old robot
- **The battery is old too.** He asks to be plugged back in, warns at 50 %, and won't dance on battery power. Check that it isn't swollen: a bulging back, or a head that doesn't sit flush. If it is, run him on mains only and take the battery out.
- **Keep him plugged in** for backups and anything that writes to his storage.
- **Give him room.** He turns by himself for a few seconds whenever he starts.

## What you can only tune by living with him
Which animations, how loud at night, how often he greets you, and how much silence means you've finished. The names and numbers are at the top of `skill/jibo-agent/jibo-agent.js`, in `brain/expressions.js` and in `brain/persona.md`. Change them.
