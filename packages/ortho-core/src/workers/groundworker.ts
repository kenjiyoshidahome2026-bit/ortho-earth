// タイル単位の地面を作る worker（役割 "ortho:ground"・2026-12-02）。中身は hpxground-remote.ts の serveHpxGround。
import { serveHpxGround, serveHpxGroundPort, type HpxGroundRequest } from "../hpxground-remote.ts";
const serve = serveHpxGround((m, transfer) => (postMessage as (m: unknown, t: Transferable[]) => void)(m, transfer));
onmessage = (e: MessageEvent<HpxGroundRequest>) => { if (e.data.type === "port") serveHpxGroundPort(e.data.port); else serve(e.data); };   // port＝頁の main からの口（陰影の材料）
