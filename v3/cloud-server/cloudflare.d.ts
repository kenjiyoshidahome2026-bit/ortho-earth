// 使う所だけの最小の形（@cloudflare/workers-types は入れない）
declare module "cloudflare:workers" {
	export class DurableObject<E> {
		protected env: E;
		constructor(state: unknown, env: E);
	}
}
