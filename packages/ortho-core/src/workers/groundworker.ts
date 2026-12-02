// タイル単位の地面を作る worker（役割 "ortho:ground"・2026-12-02）。中身は hpxground-remote.ts の serveHpxGround。
import { serveHpxGround, type HpxGroundRequest } from "../hpxground-remote.ts";
const serve = serveHpxGround((m, transfer) => (postMessage as (m: unknown, t: Transferable[]) => void)(m, transfer));
onmessage = (e: MessageEvent<HpxGroundRequest>) => serve(e.data);
