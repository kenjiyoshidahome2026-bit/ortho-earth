# 音楽：この動画のために計算で作る、静かな曲（よその曲を使わない＝どこへ載せても権利の心配が無い）。使い方：python video/music.py <秒> <出力.wav>
import sys, wave
import numpy as np

SECS, OUT = float(sys.argv[1]), sys.argv[2]
SR = 48000
rng = np.random.default_rng(2027)
N = int(SECS * SR)
mix = np.zeros((2, N + SR * 8), dtype=np.float32)
hz = lambda m: 440.0 * 2 ** ((m - 69) / 12)
BAR = 60 / 76 * 4  # 76 拍・4 拍子
# 和音（低い音, 上の音）：D add9 → Bm7 → Gmaj7 → A sus4 → D/F# → Em9 → Gmaj7 → A
CHORDS = [(38, [57, 62, 64, 66, 69]), (35, [57, 62, 66, 69, 74]), (43, [59, 62, 66, 69, 71]), (45, [57, 62, 64, 69, 74]),
          (42, [57, 62, 66, 69, 74]), (40, [59, 62, 66, 67, 71]), (43, [59, 62, 66, 67, 74]), (45, [57, 61, 64, 69, 73])]


def add(sig, at, pan=0.0, gain=1.0):
    i = max(0, int(at * SR))  # 揺らぎで 0 秒より前に出る音がある
    if i >= mix.shape[1]:
        return
    s = sig[: mix.shape[1] - i].astype(np.float32) * gain
    mix[0, i : i + len(s)] += s * np.cos((pan + 1) * np.pi / 4)
    mix[1, i : i + len(s)] += s * np.sin((pan + 1) * np.pi / 4)


def env(n, a, r):
    e = np.ones(n)
    k, j = min(n, int(a * SR)), min(n, int(r * SR))
    e[:k] = np.sin(np.linspace(0, np.pi / 2, k)) ** 2
    e[-j:] *= np.cos(np.linspace(0, np.pi / 2, j)) ** 2
    return e


def pad(m, secs, bright):
    t = np.arange(int(secs * SR)) / SR
    s = np.zeros(len(t))
    for cents in (-6, 5):
        f = hz(m) * 2 ** (cents / 1200)
        ph = rng.uniform(0, 6.28)
        for h in range(1, 7):
            s += np.sin(2 * np.pi * f * h * t + ph * h) * h ** -(2.6 - bright) * (1 + 0.25 * np.sin(2 * np.pi * 0.11 * h * t + ph))
    return s * env(len(t), 2.2, 2.6)


def bell(m, secs=3.2):
    t = np.arange(int(secs * SR)) / SR
    f = hz(m)
    return (np.sin(2 * np.pi * f * t) * np.exp(-t * 1.9) + 0.35 * np.sin(2 * np.pi * 2 * f * t) * np.exp(-t * 3.4) + 0.12 * np.sin(2 * np.pi * 3.01 * f * t) * np.exp(-t * 6)) * np.minimum(1, t / 0.006)


def low(m, secs):
    t = np.arange(int(secs * SR)) / SR
    return (np.sin(2 * np.pi * hz(m) * t) + 0.25 * np.sin(4 * np.pi * hz(m) * t)) * env(len(t), 0.4, 0.8)


bars = int(np.ceil(SECS / BAR))
for b in range(bars):
    root, notes = CHORDS[(b // 2) % 8] if SECS > 60 else CHORDS[b % 8]
    at, x = b * BAR, b / max(1, bars - 1)
    power = min(1, 0.35 + b / 8) * (1 if x < 0.93 else 0.6)  # だんだん厚く、終わりは薄く
    if SECS <= 60 or b % 2 == 0:
        long = BAR * (2 if SECS > 60 else 1) + 2.4
        for i, m in enumerate(notes):
            add(pad(m, long, 0.25 + 0.5 * power), at, (i - 2) * 0.35, 0.035 * (0.6 + 0.4 * power))
        if b >= 2 or SECS <= 60:
            add(low(root, long - 2), at, 0, 0.16 * power)
    if b >= 3 or SECS <= 60:  # 分散和音
        for s in range(8):
            if s in (0, 2, 3, 5, 6) or (power > 0.9 and rng.random() < 0.5):
                m = notes[[0, 2, 4, 1, 3, 4, 2, 1][s]] + (12 if (b // 4) % 2 else 0)
                add(bell(m), at + s * BAR / 8 + rng.normal(0, 0.004), rng.uniform(-0.6, 0.6), 0.055 * power * rng.uniform(0.7, 1))
    if b >= 8 and x < 0.9:  # 柔らかい拍
        for s in (0, 2):
            t = np.arange(int(0.5 * SR)) / SR
            add(np.sin(2 * np.pi * (46 * t + 9 * (1 - np.exp(-t * 28)) / 3)) * np.exp(-t * 8), at + s * BAR / 4, 0, 0.16 * power)
# 響き：減っていく雑音との畳み込み
L = int(3.6 * SR)
n = mix.shape[1] + L
F = 2 ** int(np.ceil(np.log2(n)))
for c in range(2):
    ir = rng.normal(size=L) * np.exp(-np.arange(L) / SR * 1.9)
    ir = np.convolve(ir, np.ones(9) / 9, "same")
    ir /= np.sqrt((ir**2).sum())
    wet = np.fft.irfft(np.fft.rfft(mix[c], F) * np.fft.rfft(ir, F), F)[: mix.shape[1]]
    mix[c] = 0.72 * mix[c] + 0.5 * wet
mix = mix[:, :N]
mix *= np.minimum(1, np.arange(N) / (1.5 * SR)) * np.minimum(1, (N - np.arange(N)) / (3.0 * SR))
mix = np.tanh(mix / np.abs(mix).max() * 1.1) * 0.7
with wave.open(OUT, "wb") as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR)
    w.writeframes((mix.T * 32767).astype("<i2").tobytes())
