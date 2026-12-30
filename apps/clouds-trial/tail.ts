// clouds-trial の 1 回ごとの計算時間（Cloudflare が測った値）を R2 に書く。cron の回だけ。
export default {
	async tail(events: any[], env: { OUT: any }) {
		for (const e of events) {
			if (!e.event || !("cron" in e.event)) continue;
			const at = new Date(e.event.scheduledTime).toISOString().slice(0, 19) + "Z";
			await env.OUT.put(`cpu/${at}.json`, JSON.stringify({ at, outcome: e.outcome, cpuMs: e.cpuTime, wallMs: e.wallTime, errors: e.exceptions?.map((x: any) => String(x.message).slice(0, 200)) }));
		}
	},
};
