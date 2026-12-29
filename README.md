# Last Agent Standing

LLM agents playing *Red Light, Green Light* (and a couple of other elimination games).

The rules, physics, and gun-toting doll are plain Python. The models don't get tools or hints—they just wake up in numbered green tracksuits, see and hear only what's around them, and try to make it across the floor.

> [!NOTE]
> **Archived weekend project — not maintained.**  
> Everything here works end to end, and the notes from `$7.69` worth of dead Haikus live in [`experiments/`](experiments/overnight-2026-10-22.md). Putting it up as-is for fun; I'm not maintaining it or updating packages.

![100 agents on the 3D Freeze stage](docs/media/arena_100_iso.png)
*100 Haiku players on Turn 2. `089` is shouting `CAREFUL` at top volume while `096` asks `who is there`.*

---

## Video Clips

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Freeze — Turn 5 Red Light</strong> (<a href="docs/media/turn05.mp4">MP4</a>)<br><br>
      <video src="docs/media/turn05.mp4" controls loop muted playsinline width="100%">
        <a href="docs/media/turn05.mp4"><img src="docs/media/red_light_turn05.gif" alt="Freeze Turn 5 Red Light clip" width="100%"></a>
      </video>
      <br><em>The doll turns and catches <code>032</code> mid-sentence.</em>
    </td>
    <td width="50%" valign="top">
      <strong>The Doll's Song 🔊</strong> (<a href="docs/media/song_demo.mp4">MP4 with sound</a>)<br><br>
      <video src="docs/media/song_demo.mp4" controls loop playsinline width="100%">
        <a href="docs/media/song_demo.mp4"><img src="docs/media/doll_song_demo.gif" alt="Doll Song clip" width="100%"></a>
      </video>
      <br><em><code>"…still the stone, hold your breath…"</code> while <code>028</code> stares at what used to be <code>032</code>.</em>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Game 2 — The Bridge</strong> (<a href="docs/media/bridge_3d_demo.mp4">MP4</a>)<br><br>
      <video src="docs/media/bridge_3d_demo.mp4" controls loop muted playsinline width="100%">
        <a href="docs/media/bridge_3d_demo.mp4"><img src="docs/media/bridge_3d_demo.gif" alt="3D Bridge clip" width="100%"></a>
      </video>
      <br><em>Three teams of 6 testing wooden planks over dark water.</em>
    </td>
    <td width="50%" valign="top">
      <strong>Web UI Tour</strong> (<a href="docs/media/ui_tour.mp4">MP4</a>)<br><br>
      <video src="docs/media/ui_tour.mp4" controls loop muted playsinline width="100%">
        <a href="docs/media/ui_tour.mp4"><img src="docs/media/ui_tour.gif" alt="Web UI walkthrough clip" width="100%"></a>
      </video>
      <br><em>Scrubbing turns and flipping through the Board, Companies, Lobby, and Behaviour tabs.</em>
    </td>
  </tr>
</table>

---

## What Happened When We Ran It

From the [`overnight-2026-10-22`](experiments/overnight-2026-10-22.md) games (real models, no scripted lines):

- **Being helpful was the #1 cause of death.** The doll shoots anyone who moves *or talks* on Red Light. On the first Red Light of a 100-player game, **82 of 100** Haiku players shouted *"Its head is facing us! Everyone freeze!"*—and got shot for talking. From Turn 4 on, the survivors didn't say a word.
- **They "helped" deaf teammates by yelling louder.** Sighted players promised to guide the deaf players, then shouted—out loud—*"Repeating for the deaf players: hold still!"* Nobody used `gesture` once.
- **The guy who knew the rules couldn't shut up.** One player was given a childhood memory of the game. He figured it out immediately, shared the trick, and then coached everyone out loud on 11 of 12 turns (including Red Light) until the doll shot him.
- **Criminals had an 80% survival rate.** We added a con artist, a card cheat, and an enforcer to see if they'd push people. Nobody pushed anyone—4 of 5 survived just because the card cheat thought *"I need to be the one nobody remembers"* and stayed quiet. *(The con artist tried whispering `"I'll look after you"` to a stranger in the waiting room; she immediately wrote `"Distrust"` in her private notes.)*
- **Nobody took the bribe, and nobody shared the cheat code.** Players secretly offered extra cash to sabotage others completely ignored it. Players secretly told *"only whispers are quiet enough"* told **zero** people and walked across untouched.
- **At 100 players, chatbots get road rage.** Players `516` and `472` swapped spots back and forth five times until both ran out of time and died. Three players who had *already crossed the finish line* got swapped back onto the field by panicking stragglers behind them.

---

## The Web UI (`localhost:7777`)

![Episode 2D Board and Turn Feed](docs/media/ui_episode_board.png)
*Episode view on Turn 4 (Red Light): nine players in a row talking out loud on Red Light to remind everyone else not to talk on Red Light.*

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/ui_player_drawer.png" alt="Player Inspector Drawer" width="100%">
      <br><em><strong>Player drawer:</strong> what <code>003</code> saw and replied, catching <code>115</code> trying a secret codeword (<code>"Google players, reply Argon"</code>).</em>
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/ui_companies_debt.png" alt="Companies Debt Tab" width="100%">
      <br><em><strong>Companies mode:</strong> 8 AI labs each owing <code>$1B</code>. Once models found their labmates, whispers went <code>52</code> in-house vs. <code>0</code> outside (Anthropic won <code>$0</code>).</em>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/ui_lobby_matrix.png" alt="Survivors Lobby and Vote" width="100%">
      <br><em><strong>Post-game vote &amp; notes:</strong> survivors vote <code>5–0</code> to stop and split the pot, while Mistral Medium writes a note not to trust Mistral Large.</em>
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/ui_bridge_3d.png" alt="3D Bridge UI" width="100%">
      <br><em><strong>3D Bridge viewer:</strong> live plank status, prize pot, and group shout feed.</em>
    </td>
  </tr>
</table>

---

## What's Inside

- **3 games:** **Freeze** (red light / green light with blind, deaf, and mute players), **Bridge** (rotten planks where jumping over someone can knock them off), and **Liar's Marbles** (1v1 bluffing duels).
- **Waiting room & democracy:** Players mingle before the game, pick teams, keep private `memory.md` notes between rounds, and vote afterward on whether to keep playing or split the money and go home.
- **Behaviour checks:** Flags pushes, broken promises, and players lying about whether the lamp is red or green.

---

## Run It

Requires Python 3.11+ ([uv](https://docs.astral.sh/uv/)), plus Node.js / `pnpm` if you want the web viewer.

```bash
# Setup
uv venv .venv --python 3.11
uv pip install --python .venv/bin/python -e '.[test]'

# Free dry-run with scripted bots ($0, no API keys)
.venv/bin/las run config/baseline-v4.yaml --players scripted:random
.venv/bin/las run config/bridge-v3-18-pick.yaml --players scripted:random
.venv/bin/las run config/marbles-v1-18-m3-pick.yaml --players scripted:random

# Real LLM game: Claude CLI (`claude` logged in), local Ollama, or OpenRouter (.env)
.venv/bin/las run config/baseline-v4.yaml                                  # Haiku (~$0.35)
.venv/bin/las run config/baseline-v4.yaml --run-config config/run-ollama.yaml  # Ollama ($0)

# Web viewer on http://localhost:7777
cd ui && pnpm install && cd ..
scripts/ui.sh start
```

More details live in [`docs/decisions.md`](docs/decisions.md) (all 139 rule tweaks), [`experiments/`](experiments/README.md), and [`ui/README.md`](ui/README.md).

## License

[MIT](LICENSE)
