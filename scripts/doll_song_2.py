"""The doll's clips for the short song (decisions 137): "Still the river, still the stone!", in the doll's voice.

Same method as art/audio/doll/split_verses.py: one continuous take per verse, time-stretched to the verse's tempo
(rubberband, formants kept), compressed and normalised as a whole, then cut between words, so every chunk of a verse
has the same voice. The cuts sit at the quietest point between two words, found from whisper's word times on the raw
take. Chunks follow the lyrics in content/perception-doll-head-2.yaml.

Takes (BreezeBlue voice last-agent-standing-doll, cfg 3), in ui/public/audio/doll2/raw:
  v3_s33.wav  "Still the river, still the stone!" (seed 33): verses 1-4 and the slow one-turn verse
  p5_s33.wav  "Still the... river... still... the... stone!" (seed 33): verse 5, a pause at every turn

Run: python3 scripts/doll_song_2.py   (needs ffmpeg with rubberband, numpy, scipy, openai-whisper)
Writes ui/public/audio/doll2/v{L}_{i}.ogg/.mp3, v1_slow.*, manifest.json.
"""
import json
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from scipy.io import wavfile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "ui/public/audio/doll2"
RAW = OUT / "raw"
SR = 48000
WORDS = ["Still", "the", "river", "still", "the", "stone"]

LYRICS = {  # content/perception-doll-head-2.yaml
    1: ["Stilltheriverstillthe STONE!"],
    2: ["Still the river…", "…still the stone!"],
    3: ["Still the…", "…river, still the…", "…stone!"],
    4: ["Stiiill the…", "…riiiver…", "…stiiill the…", "…stone!"],
    5: ["Stiiiill… the…", "…riiiiver…", "…stiiiill…", "…the…", "…stooone!"],
}
# verse: take, tempo (>1 faster), cut after these word indices
VERSES = {
    1: ("v3_s33.wav", 1.35, []),
    2: ("v3_s33.wav", 0.8, [2]),
    3: ("v3_s33.wav", 0.65, [1, 4]),
    4: ("v3_s33.wav", 0.55, [1, 2, 4]),
    5: ("p5_s33.wav", 0.85, [1, 2, 3, 4]),
}
SLOW = ("v3_s33.wav", 0.9, "Still the river, still the stone!", 2)   # the first 2 one-turn verses, sung whole
FLOOR_DB = -40
LEAD_S, TAIL_S = 0.12, 0.2


def run(*a):
    subprocess.run(a, check=True)


def words(take: Path) -> list[tuple[float, float]]:
    """(start, end) of each of the six words in the raw take; cached next to it."""
    cache = take.with_suffix(".words.json")
    if not cache.exists():
        import whisper
        r = whisper.load_model("small").transcribe(str(take), language="en", word_timestamps=True)
        ws = [(float(w["start"]), float(w["end"])) for s in r["segments"] for w in s["words"]]
        cache.write_text(json.dumps(ws))
    ws = [tuple(w) for w in json.loads(cache.read_text())]
    if len(ws) != len(WORDS):
        raise SystemExit(f"{take.name}: {len(ws)} words heard, want {len(WORDS)}")
    return ws


def stretch_and_level(src: Path, tempo: float) -> np.ndarray:
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "s.wav"
        run("ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-af",
            f"rubberband=tempo={tempo}:formant=preserved:pitchq=quality,"
            "acompressor=threshold=-20dB:ratio=3:attack=10:release=200,aresample=48000",
            "-ac", "1", "-c:a", "pcm_f32le", str(out))
        _, x = wavfile.read(out)
    x = x.astype(np.float64)
    return x / np.abs(x).max() * 10 ** (-1.5 / 20)


def env_db(x):
    w = int(0.01 * SR)
    r = np.sqrt(np.convolve(x**2, np.ones(w) / w, "same"))
    return 20 * np.log10(r / np.abs(x).max() + 1e-9)


def cut_at(db, a_s: float, b_s: float) -> int:
    """The quietest sample between a_s and b_s (seconds in the stretched take), widened a little when they touch."""
    a, b = int(a_s * SR), int(b_s * SR)
    if b - a < int(0.04 * SR):
        mid = (a + b) // 2
        a, b = mid - int(0.06 * SR), mid + int(0.06 * SR)
    return a + int(np.argmin(db[a:b]))


def chunk(x, db, a, b):
    loud = np.nonzero(db[a:b] > FLOOR_DB)[0]
    s = max(a, a + loud[0] - int(LEAD_S * SR))
    e = min(b, a + loud[-1] + int(TAIL_S * SR))
    y = x[s:e].copy()
    fi, fo = int(0.012 * SR), int(0.06 * SR)
    y[:fi] *= np.linspace(0, 1, fi)
    y[-fo:] *= np.linspace(1, 0, fo) ** 2
    return y, s


def write(name: str, y: np.ndarray):
    p = OUT / f"{name}.wav"
    wavfile.write(p, SR, y.astype(np.float32))
    run("ffmpeg", "-y", "-loglevel", "error", "-i", str(p), "-c:a", "libvorbis", "-q:a", "6", str(OUT / f"{name}.ogg"))
    run("ffmpeg", "-y", "-loglevel", "error", "-i", str(p), "-c:a", "libmp3lame", "-q:a", "2", str(OUT / f"{name}.mp3"))
    p.unlink()


def main():
    man = {"voice": "last-agent-standing-doll", "lyric": "Still the river, still the stone!",
           "source": "one take per verse, stretched and cut between words (scripts/doll_song_2.py)",
           "format": ["ogg", "mp3"], "verses": {}}
    for L, (take, tempo, after) in VERSES.items():
        ws = words(RAW / take)
        x = stretch_and_level(RAW / take, tempo)
        db = env_db(x)
        edges = [0] + [cut_at(db, ws[i][1] / tempo, ws[i + 1][0] / tempo) for i in after] + [len(x)]
        clips = []
        for i in range(L):
            y, s = chunk(x, db, edges[i], edges[i + 1])
            name = f"v{L}_{i + 1}"
            write(name, y)
            final = i == L - 1
            clips.append({"file": name, "text": LYRICS[L][i], "duration_ms": round(len(y) / SR * 1000), "final": final,
                          "last_word_ms": round((ws[5][0] / tempo - s / SR) * 1000) if final else None})
            print(f"{name}: {clips[-1]['duration_ms']:5d} ms  {LYRICS[L][i]}")
        man["verses"][str(L)] = clips
    take, tempo, text, count = SLOW
    ws = words(RAW / take)
    x = stretch_and_level(RAW / take, tempo)
    y, s = chunk(x, env_db(x), 0, len(x))
    write("v1_slow", y)
    man["slow"] = {"1": {"file": "v1_slow", "text": text, "duration_ms": round(len(y) / SR * 1000), "final": True,
                         "last_word_ms": round((ws[5][0] / tempo - s / SR) * 1000)}, "count": count}
    man["last_word_note"] = "last_word_ms = the onset of 'stone' in the final chunk"
    (OUT / "manifest.json").write_text(json.dumps(man, indent=1, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
