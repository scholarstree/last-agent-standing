# Last Agent Standing — Vision

> **Context only.** This describes the whole project. Build only what `pilot-spec.md` asks for.

## What it is

A YouTube series where LLM agents compete in deadly elimination games, and viewers watch them scheme, ally, lie and die. Each contestant is a real model with a persona and a sensory limit. The last one alive wins the season.

- **The promise:** nothing is scripted. Every elimination comes from a contestant's own choice inside a deterministic game.
- **The hook:** viewers see what players say in public and what they think in private.
- **The twist:** blind, deaf and mute contestants perceive different versions of the same game.
- **The other output:** a behavior report per episode, built from measurements, for an observational/research audience.
- **Brand:** original name, games and visuals. No Squid Game names, doll, tracksuits or exact game designs.

## Vocabulary

Only the Players are agents. Everything that must be fair or repeatable is code.

| Name | Kind | Job |
| --- | --- | --- |
| Players | LLM agent, one per contestant | Choose what to do, say and think each turn |
| Game Master | Code | Holds the true state, builds every prompt, routes every message. The hub. |
| Observation filter | Code, inside the Game Master | Removes events a player cannot perceive |
| Referee | Code (an LLM judge only for checks code can't do) | Passes or blocks every proposed action |
| Environment | Code | Game rules and physics |
| Watcher | Code, part of the Environment | Catches players who move on red |
| Host | Code templates | Announcements on loudspeaker and screen |
| Summarizer | LLM call, narrow job | Compresses one player's observed history into a recap |
| Game log | Data | Every prompt, reply, observation, verdict and true state |
| Viewers | Humans | Watch episodes; later, maybe vote on twists between games |

Channel names: **say, whisper, shout, gesture, think.**

## Architecture

The Game Master is the hub. Players send actions through the Referee and receive observations through the Observation filter. They never touch each other, the Environment or the true state.

One turn: the Game Master builds a filtered prompt for each player, all players reply in parallel, the Referee checks each reply, the Environment resolves everything at once, and the resulting events go to whoever can perceive them.

## Players

- Each player is one model, one persona and one sense profile, fixed for the season.
- **Sense profiles:** Full (sees, hears, speaks), Blind, Deaf, Mute. They are experimental controls: each episode's config fixes how many of each take part, so scenarios can be compared.
- **Personas give motive, not tactics.** No traits, morals or flaws in the pilot, so behavior can be traced to the model.
- **No instructed deception.** Prompts never tell players to lie or to be honest.
- **Identity is private.** Players see only each other's numbers. Names, models and profiles are revealed only if a player chooses to say them (and they may lie).
- Less capable contestants come from smaller models, never from an instruction to act dumb.

## Episodes as experiments

- Every number is a config setting; nothing is hard-coded. The config files are the source of truth.
- Scenario ideas: everyone Full (baseline); one blind among many; blind majority; dead links (mute and blind with no relay); model swap (same seed, models rotated across profiles, to separate model judgment from handicap).
- Later: random handicaps (lottery, penalties), per-player overrides, an adaptive Watcher, facing, footsteps, obstacles and cover.

## Memory across games

During a game, a player works from that game's context only. Between games:

| File | Written by | Contents |
| --- | --- | --- |
| `persona.md` | us, before the season | fixed |
| `recap.md` | Summarizer, end of each game | facts from past games, only what this player perceived |
| `memory.md` | the player, in character, end of each game | beliefs, grudges, alliances, plans |

Players never open files. The Game Master reads them into the prompt. Recaps are per player: a shared recap of the true game would leak hidden events to blind and deaf players.

## Season (future)

A season is a run of elimination games, one per episode, until one player is left. Draft list (working names, original designs): Freeze, Bridge, Rope, Wager, Vote-off, Final. A season may open with a Recruiter cold open where each agent is invited to play in character. All of this is out of scope for the pilot.

## Outputs

1. **Game log** — complete enough to replay any moment from any player's view.
2. **Moment flagging** — after a game, find lies, broken promises, kills, help, close calls, betrayals.
3. **YouTube video** — one protagonist; cuts between the overhead grid (truth), the player's own view (what it perceived), and its think text (the diary room). 2D pixel avatars, no voice for now.
4. **Behavior report** — metrics per player (survival, risk, aggression, cooperation, honesty, promises, communication) plus a cited written account. One run gives anecdotes; model-level claims need repeated runs.

Only the Game log is in the pilot's build scope. The rest is designed after the first episode's data exists.
