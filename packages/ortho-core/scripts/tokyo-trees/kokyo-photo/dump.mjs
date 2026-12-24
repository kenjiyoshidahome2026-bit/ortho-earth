import { PMTiles } from 'pmtiles';
import fs from 'node:fs';
class FS { constructor(p){this.fd=fs.openSync(p,'r');this.p=p;} getKey(){return this.p;}
 async getBytes(o,l){const b=Buffer.alloc(l);fs.readSync(this.fd,b,0,l,o);return {data:b.buffer.slice(b.byteOffset,b.byteOffset+l)};}}
const p=new PMTiles(new FS('/tmp/kp/kokyo-n16.pmtiles'));
console.log(await p.getHeader().then(h=>[h.minZoom,h.maxZoom,h.tileType]));
let n=0;for(let x=32035;x<=32062;x++)for(let y=25111;y<=25138;y++){const t=await p.getZxy(16,x,y);if(t){fs.writeFileSync(`/tmp/kp/t/${x}_${y}.webp`,Buffer.from(t.data));n++;}}
console.log(n);
