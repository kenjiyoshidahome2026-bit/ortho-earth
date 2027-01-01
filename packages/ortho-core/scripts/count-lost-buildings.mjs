#!/usr/bin/env node
// 統合（merge-lod2-*）で、代わりが無いのに消えた建物を数える（読むだけ・2027-01-02）。
// 前に地面から立っていた建物の場所を 0.8 m の升目に塗り、後の束で地面から立つ物が 20% も掛からなければ「消えた」(lost)。footIndex の不具合（点につぶれた三角形が 38 m の升の足形を全部外す・PR 1784）を探すために作った。
//   HPX_AUTHALIC=1 node count-lost-buildings.mjs --before=<重ねる前の face{f}.pmtiles（層 buildings・MLT・Norder 12）> --after=<今の face{f}.pmtiles> --face=<f> --out=<json>
//        [--shard=<i>/<N>] [--every=<k>＝升を k つに 1 つだけ見る（見積もり）] [--skip=<この束に在る升は見ない（差し替えの束）.pmtiles>]
//   この升か 8 つの隣にメッシュの層がある升だけを見る（footIndex が働くのはそこだけ）。--every の升の選び方は番号の散らし（隣り合わない）
import fs from "node:fs";
import { register } from "node:module";
import { openPMTiles } from "./lib/pm-read.mjs";
import { ringsOf } from "./lib/mlt-poly.mjs";
import { tileIdToZxy, zxyToTileId } from "../../geopbf/src/convert/pmtiles.ts";
import { nestOf } from "../src/healpix.ts";
import { hpxTilePointLonLat } from "../src/healpixvt.ts";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");
const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const fa = opt("before"), fb = opt("after"), FACE = +opt("face"), out = opt("out"), [i, N] = (opt("shard") ?? "0/1").split("/").map(Number), EVERY = +(opt("every") ?? 1), SKIP = opt("skip");
if (!fa || !fb || !out || !Number.isInteger(FACE)) { console.error("--before= --after= --face= --out= が要ります"); process.exit(2); }
const A = await openPMTiles(fa), B = await openPMTiles(fb), skip = SKIP ? new Set(await (await openPMTiles(SKIP)).list()) : new Set(), hasB = new Set(await B.list());
const ids = (await A.list()).filter(x => tileIdToZxy(x)[0] === 12 && !skip.has(x) && (Math.imul(x, 2654435761) >>> 8 & 0xffff) % EVERY === 0).sort((a, b) => a - b), S = 2048, cache = new Map();
const NAMES = new Map(), dec8 = new TextDecoder();
/** 層の名前だけ読む（中身は解かない） */
const meshTile = async (x, y) => { const id = zxyToTileId(12, x, y); let m = NAMES.get(id); if (m !== undefined) return m; m = false; if (x >= 0 && y >= 0 && x < 4096 && y < 4096 && hasB.has(id)) { const u = new Uint8Array((await B.get(12, x, y)).data); let p = 0; const vi = () => { let v = 0, k = 1, b; do { b = u[p++]; v += (b & 127) * k; k *= 128; } while (b & 128); return v; }; while (p < u.length) { const n = vi(), e = p + n; vi(); const l = vi(); if (dec8.decode(u.subarray(p, p + l)) === "buildings3d") m = true; p = e; } } NAMES.set(id, m); return m; };
const nearMesh = async (x, y) => { if (await meshTile(x, y)) return true; for (let dx = -1; dx < 2; dx++) for (let dy = -1; dy < 2; dy++) if ((dx || dy) && x + dx >= 0 && y + dy >= 0 && x + dx < 4096 && y + dy < 4096 && await meshTile(x + dx, y + dy)) return true; return false; };
const tri=(p,f)=>{let y0=Math.max(f.lo,Math.ceil(Math.min(p[1],p[3],p[5])-.5)),y1=Math.min(f.hi,Math.ceil(Math.max(p[1],p[3],p[5])-.5)-1);for(let y=y0;y<=y1;y++){const Y=y+.5;let a=1e9,b=-1e9;for(let k=0;k<6;k+=2){const q=(k+2)%6,ya=p[k+1],yb=p[q+1];if((ya<=Y)===(yb<=Y))continue;const x=p[k]+(Y-ya)/(yb-ya)*(p[q]-p[k]);if(x<a)a=x;if(x>b)b=x;}for(let x=Math.ceil(a-.5);x<b-.5;x++)f.put(x,y);}};
const poly=(rs,f,K)=>{let lo=1e9,hi=-1e9;for(const r of rs)for(let k=1;k<r.length;k+=2){if(r[k]<lo)lo=r[k];if(r[k]>hi)hi=r[k];}for(let y=Math.max(f.lo,Math.ceil(lo*K-.5));y<=Math.min(f.hi,Math.ceil(hi*K-.5)-1);y++){const Y=(y+.5)/K,X=[];for(const r of rs)for(let k=0;k<r.length;k+=2){const q=(k+2)%r.length,ya=r[k+1],yb=r[q+1];if((ya<=Y)!==(yb<=Y))X.push((r[k]+(Y-ya)/(yb-ya)*(r[q]-r[k]))*K);}X.sort((a,b)=>a-b);for(let k=0;k+1<X.length;k+=2)for(let x=Math.ceil(X[k]-.5);x<X[k+1]-.5;x++)f.put(x,y);}};
const feats=(T)=>{const o=[];for(const q of T.buildings3d?.features??[]){const m=q.geom.mesh;if(!m)continue;let a=1e9,b=-1e9;for(const v of m.z){if(v<a)a=v;if(v>b)b=v;}o.push({s:1,q,e:T.buildings3d.extent,lo:a/100,h:b/100,draw:f=>{const K=S/T.buildings3d.extent,c=q.geom.coords,t=m.tris,p=new Array(6);for(let k=0;k<t.length;k+=3){for(let e=0;e<3;e++){p[2*e]=c[2*t[k+e]]*K;p[2*e+1]=c[2*t[k+e]+1]*K;}tri(p,f);}}});}for(const q of T.buildings?.features??[])o.push({s:0,q,e:T.buildings.extent,lo:q.props.min_height??0,h:q.props.height??0,draw:f=>poly(ringsOf(q),f,S/T.buildings.extent)});return o;};
const dec=async(P,id)=>{const r=await P.get(...tileIdToZxy(id));return r?decodeMLT(new Uint8Array(r.data)):{};};
const mask=async(x,y)=>{const k=x+","+y;let m=cache.get(k);if(m){cache.delete(k);cache.set(k,m);return m;}const id=zxyToTileId(12,x,y),g=new Uint8Array(9*0+S*S),hm=new Uint16Array(S*S),sp=new Map();/* 1=地面から 2=浮いた物 */
 const T=(await B.has(12,x,y))?await dec(B,id):{};for(const f of feats(T)){const bit=f.lo<3?1:2,h=Math.max(1,Math.round(f.h*10));f.draw({lo:-400,hi:S+400,put:(px,py)=>{if(px>=0&&py>=0&&px<S&&py<S){const j=py*S+px;g[j]|=bit;if(hm[j]<h)hm[j]=h;}else{const k=(py+1e4)*1e5+px+1e4,v=sp.get(k)??[0,0];sp.set(k,[v[0]|bit,Math.max(v[1],h)]);}}});}
 m={g,hm,sp};cache.set(k,m);if(cache.size>24)cache.delete(cache.keys().next().value);return m;};
const NONE={g:new Uint8Array(S*S),hm:new Uint16Array(S*S),sp:new Map()},W=S+800,stamp=new Int32Array(W*W);let tick=0;const ll=[0,0],L=[],st={every:EVERY,ids:ids.length,cells:0,base:0,solid:0,lost:0,float:0,tower:0};
for(let n=Math.floor(ids.length*+i/+N);n<Math.floor(ids.length*(+i+1)/+N);n++){const id=ids[n];const [z,x,y]=tileIdToZxy(id);if(!await nearMesh(x,y))continue;st.cells++;const fs_=feats(await dec(A,id));if(!fs_.length)continue;const nb=[];for(let dx=-1;dx<2;dx++)for(let dy=-1;dy<2;dy++)nb.push(x+dx<0||y+dy<0||x+dx>4095||y+dy>4095?NONE:await mask(x+dx,y+dy));const at=(dx,dy)=>nb[(dx+1)*3+dy+1],me=at(0,0);
 for(const f of fs_){if(f.lo>=3)continue;st.base++;if(f.s)st.solid++;const px=[];tick++;f.draw({lo:-400,hi:S+400,put:(a,b)=>{const q=(b+400)*W+a+400;if(a<-400||a>=S+400||stamp[q]===tick)return;stamp[q]=tick;px.push(a,b);}});let c=0,g=0,fl=0,mh=0;
  for(let k=0;k<px.length;k+=2){const a=px[k],b=px[k+1];c++;let v=0,h=0;if(a>=0&&b>=0&&a<S&&b<S){v=me.g[b*S+a];h=me.hm[b*S+a];if(!(v&1)&&(a<300||b<300||a>S-300||b>S-300)){for(let dx=-1;dx<2;dx++)for(let dy=-1;dy<2;dy++)if(dx||dy){if((dx<0&&a>=300)||(dx>0&&a<=S-300)||(dy<0&&b>=300)||(dy>0&&b<=S-300))continue;const w=at(dx,dy).sp.get((b-dy*S+1e4)*1e5+a-dx*S+1e4);if(w){v|=w[0];h=Math.max(h,w[1]);}}}}
   else{const w0=me.sp.get((b+1e4)*1e5+a+1e4);if(w0){v|=w0[0];h=w0[1];}const dx=Math.floor(a/S),dy=Math.floor(b/S),o=at(dx,dy),j=(b-dy*S)*S+a-dx*S;v|=o.g[j];h=Math.max(h,o.hm[j]);}
   if(v&1)g++;else if(v&2)fl++;if(h>mh)mh=h;}
  if(c<6)continue;const r=g/c,kind=r<.2?(fl/c>.5?"float":"lost"):f.h>=20&&mh/10<f.h*.7?"tower":null;if(!kind)continue;st[kind]++;const c0=f.q.geom.coords;hpxTilePointLonLat(z,nestOf(z,FACE,x,y),c0[0],c0[1],f.e,ll);L.push({kind,s:f.s,h:+f.h.toFixed(1),now:mh/10,m2:Math.round(c*.63),cov:+r.toFixed(2),lat:+ll[1].toFixed(5),lon:+ll[0].toFixed(5),n:nestOf(z,FACE,x,y)});}}
fs.writeFileSync(out,JSON.stringify({st,L}));console.log(i,JSON.stringify(st));
