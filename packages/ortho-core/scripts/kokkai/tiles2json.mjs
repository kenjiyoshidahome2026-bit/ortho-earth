// 建物の束の升（{ix}-{iy}.mlt・面 1・Norder 12）→ 棟ごとの経緯度の JSON（offices.py・lidar-buildings.py --footprints・patch-meshes.mjs の外す棟の番号の元）
//   HPX_AUTHALIC=1 node tiles2json.mjs <升の置き場> <out.json> 2002-1570 2001-1571 …
import { register } from "node:module"; import fs from "node:fs";
const R=new URL("../../../",import.meta.url);register(new URL("tile-formats/src/node-hook.mjs",R));
const {decodeMLT}=await import(new URL("tile-formats/src/mlt.ts",R)),H=await import(new URL("ortho-core/src/healpix.ts",R));
const out=[],D0=process.argv[2];
for(const f of process.argv.slice(4)){const [ix,iy]=f.split("-").map(Number),D=decodeMLT(new Uint8Array(fs.readFileSync(`${D0}/${f}.mlt`)));
 for(const n in D){const L=D[n];L.features.forEach((q,i)=>{const c=q.geom.coords,p=[];for(let k=0;k<c.length;k+=2)p.push(H.xyfToLonLat(1,(ix+c[k]/L.extent)/4096,(iy+c[k+1]/L.extent)/4096));
  const m=q.geom.mesh;out.push({tile:f,layer:n,i,props:q.props,p,ends:[...q.geom.ends],z:m?[...m.z].map(v=>v*(m.unit??.01)):undefined,tris:m?[...m.tris]:undefined})});}}
fs.writeFileSync(process.argv[3],JSON.stringify(out));console.log(out.length,JSON.stringify(out[0]).slice(0,300));
