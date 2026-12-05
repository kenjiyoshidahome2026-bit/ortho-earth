#!/usr/bin/env python3
# Builds the final video from timeline.json, clips/ (raw shots) and out/png/ (overlays.cjs).
# Scene fields: card | clip + in (s into the clip) + optional speed [[clip_t0, clip_t1, factor], ...] applied inside the scene.
import json, subprocess, sys, os
D = os.path.dirname(os.path.abspath(__file__)); T = json.load(open(f"{D}/timeline.json"))
OUT = sys.argv[1] if len(sys.argv) > 1 else f"{D}/out/the-earth-is-round-demo-v2.mp4"
os.makedirs(f"{D}/out/seg", exist_ok=True)
FPS = 30; FADE = 0.35
def run(a): print(" ".join(a)[:300]); subprocess.run(a, check=True)
segs = []
for s in T["scenes"]:
    d = s["t1"] - s["t0"]; o = f"{D}/out/seg/{s['id']}.mp4"
    if "image" in s:
        run(["ffmpeg", "-y", "-loglevel", "error", "-loop", "1", "-t", str(d), "-i", f"{D}/{s['image']}", "-vf", f"scale=-2:790:flags=lanczos,pad=1920:1080:(ow-iw)/2:24:color=0x111111,fade=in:st=0:d=0.5,fade=out:st={d-0.5}:d=0.5,fps={FPS},format=yuv420p", "-c:v", "libx264", "-crf", "18", o])
    elif "reveal" in s or "xcard" in s:   # card a, then card b cross-fades in (EqualTiles reveal; agenda → highlighted item)
        a, b = [f"{D}/out/png/{n}.png" for n in (s["xcard"] if "xcard" in s else (s["reveal"] + "-a", s["reveal"] + "-b"))]
        xo, xd = (0.9, 1.4) if "reveal" in s else ((0.8, 0.7) if d > 3 else (0.4, 0.6))
        run(["ffmpeg", "-y", "-loglevel", "error", "-loop", "1", "-t", str(d), "-i", a, "-loop", "1", "-t", str(d), "-i", b, "-filter_complex",
             f"[0:v]fps={FPS},format=yuv420p[a];[1:v]fps={FPS},format=yuv420p[b];[a][b]xfade=transition=fade:duration={xd}:offset={xo},trim=duration={d},fade=in:st=0:d=0.5,fade=out:st={d-0.5}:d=0.5[v]",
             "-map", "[v]", "-c:v", "libx264", "-crf", "18", o])
    elif "card" in s:
        vf = f"fade=in:st=0:d=0.5,fade=out:st={d-0.5}:d=0.5" if s["t0"] > 0 else f"fade=out:st={d-0.5}:d=0.5"
        run(["ffmpeg", "-y", "-loglevel", "error", "-loop", "1", "-t", str(d), "-i", f"{D}/out/png/{s['card']}.png", "-vf", vf + f",fps={FPS},format=yuv420p", "-c:v", "libx264", "-crf", "18", o])
    else:
        src = f"{D}/clips/{s['clip']}"; pre = s.get("pre"); f = []; labels = []
        chain = s["segs"]; base = "[0:v]"
        if pre: f.append(f"[0:v]{pre},split={len(chain)}" + "".join(f"[s{i}]" for i in range(len(chain))))
        elif len(chain) > 1: f.append(f"[0:v]split={len(chain)}" + "".join(f"[s{i}]" for i in range(len(chain))))
        for i, (a, b, k) in enumerate(chain):
            src_l = f"[s{i}]" if (pre or len(chain) > 1) else "[0:v]"
            f.append(f"{src_l}trim=start={a}:end={b},setpts=(PTS-STARTPTS)/{k},fps={FPS}[p{i}]"); labels.append(f"[p{i}]")
        f.append("".join(labels) + f"concat=n={len(labels)}:v=1:a=0,trim=duration={d},scale=1920:1080,setsar=1,fade=in:st=0:d={FADE},fade=out:st={d-FADE}:d={FADE},format=yuv420p[v]")
        run(["ffmpeg", "-y", "-loglevel", "error", "-i", src, "-filter_complex", ";".join(f), "-map", "[v]", "-an", "-c:v", "libx264", "-crf", "18", "-r", str(FPS), o])
    segs.append(o)
open(f"{D}/out/seg/list.txt", "w").write("".join(f"file '{p}'\n" for p in segs))
base = f"{D}/out/seg/base.mp4"
run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", f"{D}/out/seg/list.txt", "-c", "copy", base])
# overlays: captions (fade), disclaimer + scene tags over every live scene
ins = ["-i", base]; f = []; last = "[0:v]"; n = 1
def ov(png, a, b, fade=True):
    global last, n
    ins.extend(["-loop", "1", "-t", f"{b-a:.3f}", "-i", f"{D}/out/png/{png}.png"])
    fl = f",fade=in:st=0:d={FADE}:alpha=1,fade=out:st={b-a-FADE:.3f}:d={FADE}:alpha=1" if fade else ""
    f.append(f"[{n}:v]format=rgba{fl},setpts=PTS-STARTPTS+{a}/TB[o{n}]")
    f.append(f"{last}[o{n}]overlay=eof_action=pass:enable='between(t,{a},{b})'[v{n}]"); last = f"[v{n}]"; n += 1
for s in T["scenes"]:
    if "clip" in s:
        ov("disc", s["t0"] + .3, s["t1"] - .3)
        if s.get("tag"): ov("tag-" + s["id"], s["t0"] + .3, s["t1"] - .3)
for i, (a, b, _) in enumerate(T["captions"]): ov(f"cap{i+1:02d}", a, b)
if T.get("watermark", True): ov("wm", 0, T["scenes"][-1]["t1"], fade=False)
run(["ffmpeg", "-y", "-loglevel", "error", *ins, "-filter_complex", ";".join(f), "-map", last, "-c:v", "libx264", "-preset", "slow", "-crf", "21", "-pix_fmt", "yuv420p", "-movflags", "+faststart", OUT])
print("done", OUT)
