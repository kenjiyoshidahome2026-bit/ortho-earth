// node の検定で .css の import を空の部品として読む（見た目は vite が配る）。1 つだけ走らせる時も：node --import ./tests/css.mjs --test tests/<名前>.test.mjs
import { registerHooks } from "node:module";

registerHooks({
	load: (url, context, next) => (url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context)),
});
