# 息を小さく：読み上げの wav の、話し出す前と、言葉と言葉の間に入る息の音だけを下げる（声はそのまま）。build.mjs --hush が使う。
# 使い方：python video/hush.py <入力の wav> <出力の wav>。下げた所（秒・大きさ）を 1 行ずつ出す。
import sys
import numpy as np, soundfile as sf

DROP = 26  # 下げる量（dB）
KEEP = 0.03  # 言葉の前後に残す秒（子音の頭と、語尾の響き）
LEAST = 0.14  # これより短い間は、子音の前の詰まりなので触らない


def inhale(w, sr, body, hiss, top):
    """話し出す前の、大きな息の終わり（10 ミリ秒の番号）。無ければ 0：声の高さが無く、0.2 秒より長く、その後に間がある音"""
    n = sr // 100
    quiet = body < top - 27
    a = int(np.argmin(quiet))
    gaps = [i for i in range(a, min(len(body) - 5, a + 80)) if quiet[i : i + 4].all()]
    if not gaps or gaps[0] - a < 20:
        return 0
    b = gaps[0]
    pitch = []
    for i in range(a, b - 3):
        x = w[i * n : (i + 4) * n] - w[i * n : (i + 4) * n].mean()
        c = np.correlate(x, x, "full")[len(x) - 1 :]
        pitch.append(c[sr // 400 : sr // 120].max() / (c[0] + 1e-9))
    voiced = np.mean(np.array(pitch) > 0.8)
    return b if body[a:b].max() < top - 6 and voiced < 0.15 and (hiss[a:b] < body[a:b] - 3).mean() > 0.7 else 0


def hush(w, sr):
    n = sr // 100
    m = len(w) // n
    fr = w[: m * n].reshape(-1, n)
    wide = np.stack([np.concatenate([np.zeros(n), w, np.zeros(2 * n)])[i * n : (i + 3) * n] for i in range(m)]) * np.hanning(3 * n)
    s = np.abs(np.fft.rfft(wide, 2048)) ** 2 + 1e-14
    f = np.fft.rfftfreq(2048, 1 / sr)
    db = lambda lo, hi: 10 * np.log10(s[:, (f >= lo) & (f < hi)].sum(1))
    body, hiss = db(300, 10000), db(4500, 11000)
    top = np.percentile(body, 90)
    # 言葉：300 Hz より上が大きい所と、「す」「し」のように高い音だけが大きい所
    talk = (body > top - 27) | ((hiss > top - 36) & (hiss > body - 3))
    gain, found = np.ones(m), []
    i = inhale(w, sr, body, hiss, top)
    if i:
        gain[:i] = 10 ** (-DROP / 20)
        found.append((0, i * n / sr, float(body[:i].max() - top)))
        talk[:i] = True
    while i < m:
        if talk[i]:
            i += 1
            continue
        j = i
        while j < m and not talk[j]:
            j += 1
        if (j - i) * n / sr >= LEAST and i > 0 and j < m:
            a, b = i + int(KEEP * sr / n), j - int(KEEP * sr / n)
            gain[a:b] = 10 ** (-DROP / 20)
            found.append((a * n / sr, b * n / sr, float(body[a:b].max() - top)))
        i = j
    g = np.interp(np.arange(len(w)), (np.arange(m) + 0.5) * n, np.convolve(np.pad(gain, 1, mode="edge"), np.ones(3) / 3, "valid"))
    return w * g, found


if __name__ == "__main__":
    w, sr = sf.read(sys.argv[1], dtype="float32")
    out, found = hush(w, sr)
    sf.write(sys.argv[2], out, sr)
    for a, b, d in found:
        print(f"{a:.2f}-{b:.2f}s {d:.0f} dB")
