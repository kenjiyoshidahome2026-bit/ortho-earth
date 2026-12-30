// 地球の細かい絵（昼・夜・雲、横 4096）public/sky/earth*-4k.webp を作る：node tools/make-earth.mjs <8k の絵の置き場>
// 元は Solar System Scope の 8k_earth_daymap・8k_earth_nightmap・8k_earth_clouds.jpg（https://www.solarsystemscope.com/textures/ ・CC BY 4.0）。要る物：python3 と Pillow
import { execFileSync } from "node:child_process";
const code = `
import sys
from PIL import Image
for src, to, q in (("daymap", "earth", 75), ("nightmap", "earth-night", 75), ("clouds", "earth-clouds", 60)):
    Image.open(f"{sys.argv[1]}/8k_earth_{src}.jpg").convert("RGB").resize((4096, 2048), Image.LANCZOS).save(f"{sys.argv[2]}/{to}-4k.webp", quality=q, method=5)
`;
execFileSync("python3", ["-I", "-c", code, process.argv[2], new URL("../public/sky", import.meta.url).pathname], { stdio: "inherit" });
