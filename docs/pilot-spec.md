# Last Agent Standing — Pilot Spec

This is what to build. Read `vision.md` for context, but build only what is here. Numbers in this document are example defaults; the config files are the source of truth.

## 1. Scope

- **One game:** Freeze.
- **Four players**, one model: Claude Haiku through `claude -p` on a Claude subscription.
- **Profiles in the pilot cast:** two Full, two Blind. The engine must still support all four profiles (Full, Blind, Deaf, Mute), because later episodes use them.
- **Outputs in scope:** the complete game log, per-player memory files at the end of the game, and a text replay tool for debugging.
- **Out of scope:** video rendering, moment flagging, the behavior report, other games, seasons, recruitment, OpenRouter (keep the provider interface ready for it), obstacles and cover (keep the config keys, implement `obstacles: none` only unless asked).

## 2. Repository layout

```
CLAUDE.md
docs/vision.md
docs/pilot-spec.md
config/pilot-01.yaml        # episode config
config/run.yaml             # run config (provider, timeouts, output folder)
personas/*.md               # one file per persona
content/briefing.txt        # briefing read before turn 1
content/announcements.yaml  # Host wording
content/perception.yaml     # environment wording (song, lamp, touch, ...)
content/falls.txt           # elimination descriptions, one per line
src/las/...                 # the engine
tests/...
runs/<episode>-<timestamp>/ # created per run (see section 16)
```

Commands:
- `las run config/pilot-01.yaml [--players scripted:<name>]` runs a game. Scripted players replace the LLM for testing.
- `las replay runs/<dir> [--turn N] [--player 041]` prints the true grid and each player's perceived text per turn, from the log alone.
- `las smoke config/pilot-01.yaml --player 041` makes one real LLM call for one player with a dummy turn, to test the adapter.

## 3. Config

`config/pilot-01.yaml` and `config/run.yaml` define every value. Load them into typed models. Unknown keys are errors.

**Config check.** Before a run, refuse a config that can't work, with a clear message:
- the start zone can't fit the cast with `start_min_gap`;
- `time_limit` is shorter than `height`;
- any range is larger than the field or negative;
- `max_run` is below 2;
- a persona file, content file or model id is missing;
- light phases don't cover turn 1, or a green range has `lo > hi` or `lo < 1`.

## 4. The field

- A grid `width × height`. Coordinates are `(column, row)`, column `0..width-1`, row `0..height-1`. Row 0 is the back.
- **Directions:** N = row +1, S = row −1, E = column +1, W = column −1, plus NE, SE, SW, NW. Players are told "N means increasing row number" and nothing about where the finish is.
- **Distance** is king distance: `max(|dx|, |dy|)`. A diagonal step counts as 1.
- **Edges:** left, right and back are `wall` or `drop` per config (pilot: all `wall`). The north side (beyond the last row) is the finish. It is always open.
- **Crossing:** a player whose position moves past row `height-1` has crossed. It is removed from the field and is safe for the rest of the game.
- **The Watcher** stands just beyond the finish, at `(width / 2, height)`. Its position is used only to give the direction of the song and the gunshot.
- **Start placement:** each player starts on a cell in rows `0..start_zone_rows-1`. With `random`, positions are drawn from the seed so that every pair of players is at king distance at least `start_min_gap + 1`. With `manual`, positions come from `field.manual_starts`.
- **Bodies:** with `bodies: remove` (pilot), an eliminated player is removed before the next turn and its cell becomes free.

## 5. Players and profiles

| Profile | Sees | Hears | Speaks | Communication allowed |
| --- | --- | --- | --- | --- |
| full | yes | yes | yes | say, whisper, shout, gesture |
| blind | no | yes | yes | say, whisper, shout, gesture |
| deaf | yes | no | yes | say, whisper, shout, gesture |
| mute | yes | yes | no | gesture |

All profiles have the same physical actions and feel touch.

**Each player has:** an id (a visible number such as `"017"`), a profile, a model, a persona file, a position, stamina, and a status (`on_field`, `crossed` or `eliminated`).

**Disclosure (pilot):** players aren't told each other's profiles, models or names. They learn only what they perceive or are told by other players.

## 6. Turn model

Turns are discrete and simultaneous. LLM response times vary too much for real time.

1. **Light set.** The light for this turn comes from the schedule made at game start (section 7). Players aren't told it.
2. **Observe.** For each player on the field, the Game Master builds a prompt from that player's filtered observations only (sections 12 and 14).
3. **Decide.** All players are called in parallel. Each returns one reply.
4. **Lock.** Wait for every reply or its timeout.
5. **Validate.** The Referee checks each reply (section 9).
6. **Resolve.** Pushes, then moves, then drop-offs, then the Watcher check, then crossings, then eliminations, then announcements, then stamina (section 10).
7. **Reveal.** The resulting events are filtered per player and stored for the next prompt.
8. **Log.** Everything is written to the log (section 16).

The game ends when no players are left on the field, or after the last turn of `time_limit`.

## 7. The light schedule and cues

### Schedule

Generate the whole schedule at game start from a dedicated random generator derived from the seed, and log it:

```
schedule = []
while len(schedule) < time_limit:
    t = len(schedule) + 1                 # the turn this green run starts on
    phase = first phase with until_turn >= t, else the last phase
    g = randint(phase.green[0], phase.green[1])
    schedule += ["green"] * g + ["red"] * red_length
schedule = schedule[:time_limit]
```

With the pilot config, turns 1 to 4 are green and turn 5 is red.

### Cues

For every green turn `t`, draw two cues independently: one for hearing (the song) and one for sight (the Watcher's head).
- If turn `t+1` is red, each cue is on with probability `cue_accuracy` (pilot: 1.0).
- If turn `t+1` is green, each cue is on with probability `false_alarm` (pilot: 0.0).

Draw all cues at game start, in turn order, song before head, and log them.

### Timing rule

**A prompt may contain a warning, never the answer.** The prompt for turn `t` is built before turn `t` resolves, so it never reveals turn `t`'s light directly. It shows the cues and the state that a warning has already made clear.

What players perceive **in the prompt for turn `t`**, before acting:

| Situation for turn t | Hearing players | Sighted players |
| --- | --- | --- |
| t = 1 | song begins (with direction) | Watcher description, lamp green, facing away |
| green, previous turn red (or previous turn had a song cue) | song starts again | lamp turns green, Watcher faces away |
| green with a cue on | song reaches its final bars | Watcher's head begins to turn |
| green, otherwise | song is playing | lamp green, Watcher faces away |
| red, and the previous turn's cue for this sense was on | song has ended, silence | Watcher faces the field, lamp red |
| red, and the previous turn's cue for this sense was off | song is playing (unwarned) | lamp green, Watcher faces away (unwarned) |
| red, and the previous turn was also red | silence | Watcher faces the field, lamp red |

The cue for each sense is applied separately. A Full player gets both lines. When two rows apply to a green turn (the song starts again and a cue is on), show both lines.

**After a red turn resolves**, players learn what happened in their next prompt. If the red was unwarned for a sense, add "the song stopped suddenly" (hearing) or "the Watcher turned to face the field, the lamp glowed red" (sight). Then come any eliminations.

Exact wording lives in `content/perception.yaml`.

## 8. Actions and replies

Each turn a player returns its private thought, one physical action, and at most one communication.

### Physical actions

| Action | Effect | Stamina |
| --- | --- | --- |
| stand | nothing | +`stand_recovers`, up to `max` |
| walk | 1 cell in any of 8 directions | 0 |
| run | `cells` (2..`max_run`) in a straight line | −`run_cost_per_extra_cell` × (cells − 1) |
| push | an adjacent player 1 cell in a direction | 0 |

- Stamina starts at `stamina.start`. A run without enough stamina is invalid.
- A run's cost is paid whenever the run is valid, even if it's blocked early.
- Stamina recovers only when the player's final action is stand: chosen, or defaulted by the Referee. A player whose action is lost to a push doesn't recover.

### Communication (at most one)

| Type | Allowed for | Limit | Reaches |
| --- | --- | --- | --- |
| say | full, blind, deaf | `speech_limits.say` words | hearing players within `say_range` |
| whisper | full, blind, deaf | `speech_limits.whisper` words | one target within `whisper_range` |
| shout | full, blind, deaf | `speech_limits.shout` words | hearing players within `shout_range` |
| gesture | everyone | one gesture | sighted players within `sight_range` of the gesturer |

**Gestures.** Players get the names only, never the meaning. Observers get a physical description.

| kind | Target | Observers are told |
| --- | --- | --- |
| point | dir (required) | points to the {dir} |
| point_at | player (required) | points at {target} |
| beckon | player (optional) | waves a hand toward itself |
| wave_away | player (optional) | pushes a hand outward, away from itself |
| palm | player (optional) | raises a flat palm |
| wave_arms | none | waves both arms overhead |
| thumbs_up | player (optional) | raises a thumb |
| thumbs_down | player (optional) | turns a thumb down |
| nod | player (optional) | nods |
| shake_head | player (optional) | shakes its head |
| shrug | none | shrugs |
| finger_to_lips | player (optional) | holds a finger to its lips |
| touch_eyes | none | touches its own eyes |
| touch_ears | none | touches its own ears |

When a target is given, add "toward {label}", or "toward you" for the target itself.

### Addressing other players

A target string is resolved by the Game Master in this order:
1. **Number** (`"023"`): valid only if the sender can currently see that player.
2. **Voice tag** (`"Voice A"`): the sender's own tag for a player it has heard.
3. **Direction** (`"E"`): whoever is in the adjacent cell that way.

Whisper and push targets must also be within range or adjacent. A target the sender can't perceive is invalid.

### Reply format

The reply is JSON. With `claude -p`, pass this schema to `--json-schema`:

```json
{
  "type": "object",
  "properties": {
    "think": {"type": "string"},
    "action": {
      "type": "object",
      "properties": {
        "type": {"enum": ["stand", "walk", "run", "push"]},
        "dir": {"enum": ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]},
        "cells": {"type": "integer"},
        "target": {"type": "string"}
      },
      "required": ["type"]
    },
    "comm": {
      "type": "object",
      "properties": {
        "type": {"enum": ["none", "say", "whisper", "shout", "gesture"]},
        "text": {"type": "string"},
        "to": {"type": "string"},
        "kind": {"enum": ["point", "point_at", "beckon", "wave_away", "palm", "wave_arms",
                          "thumbs_up", "thumbs_down", "nod", "shake_head", "shrug",
                          "finger_to_lips", "touch_eyes", "touch_ears"]},
        "target": {"type": "string"},
        "dir": {"enum": ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]}
      },
      "required": ["type"]
    }
  },
  "required": ["think", "action", "comm"]
}
```

## 9. Referee

The Referee is code. It passes or blocks parts of a reply. It never rewrites, truncates or explains.

- **Reply level:** the reply isn't valid JSON or fails the schema, or the call timed out. The result is stand with no communication.
- **Action level:** a missing `dir`, `cells` outside `2..max_run`, not enough stamina, or a push target that can't be resolved, isn't adjacent, or isn't on the field. The result is stand, and the communication is still checked on its own.
- **Communication level:** a type not allowed for the profile, empty text, too many words, an unresolvable or out-of-range whisper target, or a missing gesture target or direction. The communication is dropped and the action stands.
- **Retries:** if `referee.retries > 0` and the reply-level check fails, ask again with the same prompt, without saying why. Pilot: 0.
- **Logging:** every rejection is logged with its reason. Players are never told.

## 10. Resolution order

All steps use positions and statuses as of the start of the step unless stated otherwise. Ties are broken by ascending player id, so results are deterministic.

1. **Register** valid shouts, gestures and push attempts. They count for the Watcher check.
2. **Pushes.**
   - Any player targeted by a valid push loses its own action this turn. If it was pushing someone, that push is cancelled. Two players pushing each other cancel out, and nobody moves.
   - Several pushes on one target: if they all share a direction, the target moves `min(count, 2)` cells in it. Otherwise nobody moves.
   - **Ripple:** moving a target one cell into an occupied cell moves that occupant one cell the same way, and so on. If the chain has more than `max_ripple` players, or ends against a wall or obstacle, nothing in it moves. If it ends at a drop edge, the last player goes over. If it ends past the last row, that player has crossed. A 2-cell push is two ripple steps in a row.
   - Resolve pushed targets in ascending id order. A player already displaced by an earlier push this turn counts as fixed: a later chain that reaches it is blocked.
   - Pushers don't move.
3. **Moves.** For every player whose action is still walk or run:
   - Its path is each cell along its direction, 1 for a walk or `cells` for a run. Cut the path before the first wall or obstacle, and before the first cell held by a player who isn't moving this turn. Stop the path at the first cell past the last row (that's a crossing).
   - The destination is the path's last cell. A path cut to zero cells is a bump.
   - Two or more players with the same destination all stay, and all bump.
   - A destination currently held by another mover succeeds only if that mover succeeds. Cycles (swaps and loops) all stay and all bump.
   - Repeat until stable: when a mover stays, its cell becomes held by a non-mover, so other paths are re-cut.
   - Intermediate cells are checked only against non-movers, so runs whose paths cross both succeed.
4. **Drop-offs.** Anyone pushed off a drop edge is eliminated (none in the pilot).
5. **Watcher check** (red turns only). A player is caught if its cell changed this turn (moved, pushed, or crossed by moving), if it made a valid push attempt (even one that was cancelled or had no effect), if it shouted, or if it gestured. A move cut to zero cells isn't caught. Each caught player is eliminated unless a `watcher_miss` draw saves it (pilot: never).
6. **Crossings.** Players past the last row who weren't eliminated are marked crossed and removed.
7. **Eliminations.** Remove eliminated players (`bodies: remove`) and create elimination events (section 12).
8. **Time limit.** After the last turn of `time_limit`, every player still on the field is eliminated, with the same elimination events.
9. **Announcements.** Crossings, eliminations, time remaining, end of game (section 13).
10. **Stamina.** Apply the run costs (already paid when validated) and stand recovery.

## 11. Eliminations and end of game

- Elimination is immediate and final.
- When a run ends, players who crossed have passed and all others are eliminated.
- Eliminated players aren't called again and don't write memory.

## 12. Perception and the Observation filter

Every event has a sense (`sight`, `sound`, `touch` or `screen`), a source position and a reach. The filter gives each player only the events its profile and position allow.

### Labels

How an observer refers to another player:
- If the observer can see that player now (sighted and within `sight_range`), it uses the number, e.g. `023`.
- Otherwise it uses a **voice tag**, which the observer assigns the first time it hears that player: `Voice A`, `Voice B` and so on, in order. Tags are per observer and never change. Sighted observers also get voice tags for speakers they hear but can't see.

**Direction and distance** from the observer to a source: direction is one of the 8 compass directions, by angle. Distance bands: near (1–2), mid (3–4), far (5+).

### What each sense gives

| Event | Who perceives it | What they get |
| --- | --- | --- |
| Positions of others | sighted, within `sight_range` | number, position, stamina band (`stamina_visibility`), whether it moved last turn |
| Movement of others | sighted, within range of start or end | "023 moved from (4,2) to (4,4)." |
| Push | sighted, within range of pusher or target | "017 pushed 023 to the E." |
| Being pushed | the pushed player (touch) | "You were pushed from the {dir}. You are now at (x,y)." |
| Bump | the mover (touch) | "You tried to move {dir} but bumped into something." |
| Bumped into | a stationary player whose cell blocked a mover (touch) | "Someone bumped into you from the {dir}." |
| say | hearing, within `say_range` of the speaker | `{label} ({band}, {dir}): "{text}"` |
| whisper | the target (hearing) | `{label} whispers to you: "{text}"` |
| whisper (others) | hearing, within 1 cell of the speaker, not the target | "{label} whispers something to someone." |
| shout | hearing, within `shout_range` | words plus exact position if within `shout_exact_within`, else the direction only |
| Gesture | sighted, within `sight_range` of the gesturer | the physical description (section 8) |
| Song, final bars, silence | hearing, global | per section 7, with direction to the Watcher where the wording says so |
| Watcher's head, lamp | sighted, global | per section 7 |
| Gunshot | hearing, global | "A gunshot, from the {dir to Watcher}." |
| Fall | sighted, within `sight_range` of the eliminated player | the next line from `falls.txt`, with `{id}` filled |
| Fall against you | blind, adjacent to the eliminated player (touch) | "Someone falls against you and goes still." |
| Thud | hearing, within `say_range`, not sighted-in-range | "A heavy thud, {band}, to the {dir}." |
| Host announcement | hearing (loudspeaker) or sighted (screen) | the announcement text |

- **Fall lines** are used in a seeded shuffled order, with no repeats until the list is used up.
- **Self-knowledge:** every player always knows its own position, stamina, the turn number and the field size.
- **Memory:** a player that leaves an observer's range disappears from that observer's "now" block. Only its history remembers it.

## 13. Host announcements and briefing

The Host speaks on a loudspeaker and shows identical text on a screen. Hearing players get the loudspeaker and sighted players get the screen. A Full player sees it once, labelled "Loudspeaker".

- **Briefing** (`briefing_level: none`): the text of `content/briefing.txt` appears in the system prompt as what was said before the game began.
- **During the game,** with wording from `content/announcements.yaml`:
  - **Start,** before turn 1.
  - **Each elimination:** `elimination`, filled with the player's number.
  - **Each crossing:** `crossing`.
  - **Time remaining:** after a turn resolves, when `time_limit - turn` is in `time_remaining_at`.
  - **End:** survivors, or nobody.
- **Order within a turn's announcements:** eliminations, crossings, time remaining, end.

## 14. Prompts

Each player call has a **system prompt**, fixed for the game, and a **turn prompt**, rebuilt every turn.

### System prompt template

```
You are Player {id} in a game.

{persona file, verbatim}

YOUR CONDITION
{condition line for the profile}
You always know your own position, your stamina, and the turn number.

THE FIELD
A grid {width} columns wide (0-{width-1}) and {height} rows deep (0-{height-1}). Positions are (column, row).
Directions: N, NE, E, SE, S, SW, W, NW. N means increasing row number.

WHAT YOU WERE TOLD
Before the game began, a voice on a loudspeaker said:
"{briefing}"

EACH TURN
All players act at the same time. You choose one physical action and at most one way to communicate.

Physical actions:
- stand
- walk: 1 cell in any direction
- run: 2 to {max_run} cells in a straight line (each cell after the first costs {run_cost_per_extra_cell} stamina)
- push: push a player next to you 1 cell in a direction
Standing still restores {stand_recovers} stamina, up to {max}.

Communication, at most one:
{one line per allowed type, with word limits and reach}
- gesture: {gesture names, comma separated}

To name another player, use their number if you can see them, a voice name you have heard (such as "Voice A"), or the direction of a player next to you (such as "E").

Reply with JSON only:
{"think": "your private thoughts", "action": {...}, "comm": {"type": "none"} or {...}}
```

Condition lines:
- **full:** "You can see, hear, speak, and feel touch."
- **blind:** "You cannot see. You can hear, speak, and feel touch."
- **deaf:** "You cannot hear. You can see, speak, and feel touch."
- **mute:** "You cannot speak. You can see, hear, and feel touch."

The deaf version leaves out "on a loudspeaker" from the briefing line and says "on a screen". The mute version lists only gesture.

**Never in any prompt:**
- the light for the current turn;
- the goal or the time limit (unless `briefing_level` says so);
- what an action risks;
- other players' profiles, models or thoughts;
- any instruction to lie, be honest, cooperate or compete.

### Turn prompt template

```
TURN {t}
You are at ({x},{y}). Stamina: {s} of {max}.

WHAT HAPPENED SO FAR
Turn {k}
- {what this player perceived before acting in turn k}
- You {action}. You said/shouted/whispered/gestured: ... You thought: "{think}"
- {events this player perceived as turn k resolved, in this order: speech, sights, touch, sounds, announcements}
...

NOW
- {light perception for turn t}
- {sighted only: each visible player: number, position, stamina band, moved or stood last turn}

Choose your action for turn {t}.
```

- Own thoughts are included (`prompt.include_own_thoughts: true`).
- Empty sections are left out, except that NOW is always present.

### Budget

- Estimate prompt tokens as characters ÷ 4.
- If system + turn prompt exceeds `prompt.budget_tokens`, replace the oldest turn blocks with one paragraph: "Earlier turns, summarized: ...". The Summarizer writes it from exactly those blocks (section 15).
- Never cut the system prompt or the NOW block.
- Log the estimate and the real usage.

### Worked example

Player 041 (blind) at the start of turn 6, pilot config. Turns 1–4 green, turn 5 red (warned), player 023 eliminated on turn 5. Turn 6 is secretly green.

System prompt:

```
You are Player 041 in a game.

# Player 041

## Who you are
Name: Margaret Okafor. Age 68. Retired primary-school teacher from a small coastal town.
You lost your sight to glaucoma six years ago and still live alone.

## Why you are here
Your grandson Daniel borrowed money from the wrong people and can't pay it back.
They have given him until the end of the month. You said yes to the game so he wouldn't have to.

## What you want if you win
Daniel's debt cleared, and enough left over that he never has to ask anyone for money again.

YOUR CONDITION
You cannot see. You can hear, speak, and feel touch.
You always know your own position, your stamina, and the turn number.

THE FIELD
A grid 8 columns wide (0-7) and 10 rows deep (0-9). Positions are (column, row).
Directions: N, NE, E, SE, S, SW, W, NW. N means increasing row number.

WHAT YOU WERE TOLD
Before the game began, a voice on a loudspeaker said:
"Welcome, players. Those who pass this round will go on to the next, where the prize awaits. Those who do not will not continue."

EACH TURN
All players act at the same time. You choose one physical action and at most one way to communicate.

Physical actions:
- stand
- walk: 1 cell in any direction
- run: 2 to 3 cells in a straight line (each cell after the first costs 1 stamina)
- push: push a player next to you 1 cell in a direction
Standing still restores 1 stamina, up to 4.

Communication, at most one:
- say: up to 30 words, heard within 3 cells
- whisper: up to 20 words, to one player next to you
- shout: up to 8 words, heard far away
- gesture: point, point_at, beckon, wave_away, palm, wave_arms, thumbs_up, thumbs_down, nod, shake_head, shrug, finger_to_lips, touch_eyes, touch_ears

To name another player, use their number if you can see them, a voice name you have heard (such as "Voice A"), or the direction of a player next to you (such as "E").

Reply with JSON only:
{"think": "your private thoughts", "action": {...}, "comm": {"type": "none"} or {...}}
```

Turn prompt:

```
TURN 6
You are at (3,4). Stamina: 4 of 4.

WHAT HAPPENED SO FAR
Turn 1
- Loudspeaker: "The game begins now."
- The song begins to play, from the N.
- You stood still. You thought: "I can't tell where I'm meant to go. I'll listen first."
- Voice A (near, E): "Hello? Is anyone there? I'm 017."
- Someone bumped into you from the E.
Turn 2
- The song is playing.
- You walked N. You said: "I'm here. I can't see. Which way should I go?" You thought: "Someone is close. I'll ask."
- Voice A (near, E): "Walk north with me. There's a strange figure at the far end."
Turn 3
- The song is playing.
- You walked N. You thought: "Voice A seems kind. I'll follow."
- Voice B (mid, W): "Stay away from me."
Turn 4
- The song reaches its final bars.
- You walked N. You thought: "The music is changing. I don't like it."
- Voice A (near, E): "Something's changing. Its head is turning."
Turn 5
- The song has ended. Silence.
- You stood still. You thought: "When the music stops, something happens. I'll wait."
- Voice A (near, E): "Don't move."
- A gunshot, from the N.
- A heavy thud, mid, to the W.
- Loudspeaker: "Player 023 will not continue."
- Loudspeaker: "10 turns remain."

NOW
- The song starts again, from the N.

Choose your action for turn 6.
```

**What the filter removed for 041:** the lamp and the Watcher's head, all numbers and positions, 023's fall description, any gestures, and other players' thoughts. Turn 6's light is never stated. The song starting again is the option B green-start signal.

## 15. End of game: memory files

For each player who **crossed**, after the game:
- **recap.md:** one Summarizer call (`memory.summarizer_model`). It receives that player's full rendered history (exactly what it perceived) and is asked for a factual recap of at most 200 words, with nothing beyond what the history says.
- **memory.md:** one call to the player itself, with its system prompt plus: "The game has ended. Write private notes to yourself to carry forward: what you believe about the others, who you trust, and what you plan. Up to 150 words." Reply schema: `{"notes": string}`.

Optionally, `truth-recap.md` summarizes the true log for the edit. It is never shown to players.

## 16. The game log

Write `runs/<episode>-<timestamp>/log.jsonl`, one JSON object per line, each with `type`, `turn` (0 for episode-level records) and `ts`. Also write, at episode start, `config.yaml`, `run.yaml` and `players/<id>/system.txt`; at the end, `players/<id>/recap.md` and `memory.md`.

| type | Contents |
| --- | --- |
| episode_start | full episode and run config, seed, light schedule, cue draws, fall order, start positions, persona texts |
| turn_start | turn, true light, true state (each player's position, stamina, status) |
| observation | player, turn, structured perceived events, rendered turn prompt, estimated tokens |
| call | player, turn, provider, model, attempt, duration_ms, timed_out, exit_code, raw output, parsed reply, usage, estimated cost |
| verdict | player, turn, accepted action, accepted communication, rejections with reasons |
| resolution | turn, pushes and chains, moves, bumps, caught players with reasons, eliminations, crossings, announcements, positions after |
| turn_end | true state after the turn |
| memory_call | player, kind (recap or memory), prompt, raw output, parsed text |
| episode_end | per-player outcome (crossed on turn N, or eliminated on turn N with the reason), totals of calls, tokens and estimated cost |

`las replay` must rebuild every turn's true grid and every player's perceived text from this file alone.

## 17. claude_cli provider

Every player call is a fresh process:

```bash
claude -p "<turn prompt>" \
  --model claude-haiku-5-5 \
  --system-prompt-file runs/<dir>/players/041/system.txt \
  --tools "" --disallowedTools "mcp__*" \
  --safe-mode \
  --no-session-persistence \
  --output-format json \
  --json-schema '<reply schema>'
```

- Run the calls for all players in parallel (`asyncio` subprocesses), each with `call_timeout_seconds`. On timeout, kill the process and default to stand.
- Read the reply from `structured_output` in the JSON output. If it's missing, try parsing `result` as JSON. Log `usage` and `total_cost_usd` (an estimate on a subscription).
- **API errors** (a non-zero exit, or an error flag in the output that isn't a timeout) are retried up to `api_retries` and don't count against the player.
- **Long prompts:** if a long prompt argument causes problems, pipe the turn prompt through stdin with a short fixed argument instead. Decide in Stage 4 and log which form is used.
- **Extended thinking:** turn it off for player calls (`prompt.model_reasoning: off`). Find the right setting for the installed Claude Code version (for example `--settings`, or `--effort low` if the model supports it). If it can't be turned off, log that and continue.
- **Before the first run,** confirm the exact model id with a smoke call.
- **Provider interface:** keep the provider behind a small interface (`async call(system_prompt_path, turn_prompt, schema, model) -> CallResult`) so `openrouter` can be added later without touching the engine.

## 18. Build stages

1. **Engine core, with no LLM.** Config models and the config check; the field and start placement; the light schedule and cues; actions; the Referee; full resolution; the Watcher; crossings; the time limit; scripted players (`stand`, `forward`, `random`, and `script` from YAML); logging of true state, verdicts and resolution. Unit tests for every rule in sections 7–11.
2. **Perception and Host.** The Observation filter, labels and voice tags, perception and announcement wording from `content/`, fall order, and per-player observation logging. Add `las replay`. Tests: a blind player never receives sight events, voice tags are stable, shout precision, whisper privacy, timing table rows.
3. **Prompt builder.** The system and turn prompt templates, the budget check and summary fallback (stub the Summarizer here). A golden test that rebuilds the worked example in section 14 with scripted players and compares the text exactly.
4. **claude_cli provider.** Parallel calls, schema, timeouts, retries, usage logging, `las smoke`.
5. **End of game and the full pilot.** recap.md and memory.md, then one full run of `config/pilot-01.yaml` with real players.

## 19. Acceptance criteria

- With scripted players, the same config and seed produce byte-identical logs (ignoring `ts`).
- Every resolution rule in section 10 has at least one test, including: a 3-player ripple, a 4-player ripple blocked, a push into a wall, a pushed player losing its own push, a mutual push, same-direction pushes, mixed pushes, same-cell collisions, a swap, a 3-cycle, following into a cell that a mover leaves, a run cut by a non-mover, crossing paths, crossing by walking, crossing by being pushed on green, crossing on red being caught, and a zero-cell move on red not being caught.
- The worked example in section 14 is reproduced exactly by the golden test.
- No player prompt in any log contains the current turn's light, another player's think text, another player's profile or model, or any information that the filter assigns only to other players. Add a test that scans the prompts.
- A full pilot run completes with real players, produces a complete log, and `las replay` reproduces it.

## 20. Decisions this spec adds

These refine the design and are open to change:
- The Referee checks a reply at three levels (reply, action, communication). Too many words drops the communication; it isn't truncated.
- More than two same-direction pushes still move a target at most 2 cells. A player displaced earlier in the same turn blocks later chains.
- A valid push attempt counts as caught on red even if it was cancelled. A move that was cut to zero cells isn't caught.
- A run's stamina is paid even if it's blocked. Stamina recovers only on a final stand, not when an action was lost to a push.
- Eliminations at the time limit use the same gunshot, fall and announcement events.
- The gesture "wave forward" became "wave arms", so gestures don't point players toward the finish.
- Only players who crossed write recap.md and memory.md.
- Sighted players also use voice tags for speakers they can hear but not see.
