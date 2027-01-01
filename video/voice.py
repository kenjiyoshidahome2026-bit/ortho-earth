# 読み上げ：video/<作品>/words/<言語>.json の say（無ければ text）を、行ごとの wav にする。できた物は video/out/<作品>/voice/<言語>/<行>.wav。
# 声は Qwen3-TTS（Apache-2.0。日・英・中・韓・独・仏・露・葡・西・伊）。--check で、音声認識に聞かせて、読み違いの多い行を読み直す。
# 用意：pip install qwen-tts soundfile faster-whisper。使い方：python video/voice.py <作品> <言語> [--check] [--only 行,行]
import argparse, difflib, hashlib, json, pathlib, re, unicodedata

LANGS = {  # 言語 → (モデルの言語名, 声)
    "ja": ("Japanese", "Ono_Anna"), "en": ("English", "Ryan"), "zh": ("Chinese", "Serena"), "ko": ("Korean", "Sohee"),
    "de": ("German", "Ryan"), "fr": ("French", "Serena"), "ru": ("Russian", "Ryan"), "pt": ("Portuguese", "Serena"),
    "es": ("Spanish", "Ryan"), "it": ("Italian", "Serena"),
}
MODEL = "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice"
STYLE = "Calm, warm documentary narrator. Clear, unhurried, quietly confident."
ap = argparse.ArgumentParser()
ap.add_argument("film"); ap.add_argument("lang"); ap.add_argument("--check", action="store_true"); ap.add_argument("--only", default="")
ap.add_argument("--part", default="0/1", help="k/n: every n-th line, to run several at once")
a = ap.parse_args()
here = pathlib.Path(__file__).parent
words = json.loads((here / a.film / "words" / f"{a.lang}.json").read_text())
out = here / "out" / a.film / "voice" / a.lang
out.mkdir(parents=True, exist_ok=True)
language, speaker = LANGS[a.lang]
k, n = map(int, a.part.split("/"))
jobs = []
for i, (id, line) in enumerate(words["lines"].items()):
    say = re.sub(r"\s*\n\s*", "" if a.lang in ("ja", "zh") else " ", line.get("say", line["text"]))
    key = hashlib.sha256(json.dumps([say, language, speaker, MODEL, STYLE]).encode()).hexdigest()[:16]
    mark = out / f"{id}.json"
    if i % n != k or (a.only and id not in a.only.split(",")):
        continue
    if not a.only and mark.exists() and json.loads(mark.read_text())["key"] == key:
        continue
    jobs.append((id, say, line["text"], key, mark))
if jobs:
    import numpy as np, soundfile as sf, torch
    from qwen_tts import Qwen3TTSModel

    dev = "cuda" if torch.cuda.is_available() else "cpu"
    model = Qwen3TTSModel.from_pretrained(MODEL, device_map=dev, dtype=torch.float32 if dev == "cpu" else torch.bfloat16)
    ear = None
    if a.check:
        from faster_whisper import WhisperModel

        ear = WhisperModel("small", compute_type="int8")
    plain = lambda s: "".join(c for c in unicodedata.normalize("NFKC", s).lower() if c.isalnum())
    for id, say, text, key, mark in jobs:
        best = None
        for seed in range(1, 4 if a.check else 2):
            torch.manual_seed(seed)
            wav, sr = model.generate_custom_voice(text=say, language=language, speaker=speaker, instruct=STYLE,
                                                   max_new_tokens=int(13 * (2 + len(say) * (0.3 if a.lang in ("ja", "zh", "ko") else 0.12))))  # 終わりを見失って、いつまでも続けることがある
            w = np.asarray(wav[0], dtype=np.float32)
            loud = np.flatnonzero(np.abs(w) > 0.025)  # 頭の息の音は落とす
            w = w[max(0, loud[0] - sr // 50) : loud[-1] + sr // 8]
            heard, score = "", 1.0
            if ear:
                t = np.arange(0, len(w) / sr, 1 / 16000)
                heard = "".join(x.text for x in ear.transcribe(np.interp(t, np.arange(len(w)) / sr, w).astype(np.float32), language=a.lang)[0])
                score = max(difflib.SequenceMatcher(None, plain(x), plain(heard)).ratio() for x in (say, text))
            if best is None or score > best[0]:
                best = (score, w, sr, heard, seed)
            if score > 0.85:
                break
        score, w, sr, heard, seed = best
        sf.write(out / f"{id}.wav", w, sr)
        mark.write_text(json.dumps({"key": key, "secs": round(len(w) / sr, 2), "score": round(score, 2), "seed": seed, "heard": heard}, ensure_ascii=False))
        print(id, f"{len(w) / sr:.1f}s", f"{score:.2f}", heard, flush=True)
