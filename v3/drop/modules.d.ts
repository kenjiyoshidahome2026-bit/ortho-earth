/** Draco の復号器（emscripten）。使う口だけを draco.ts で確かめる */
declare module "draco3dgltf/draco_decoder_gltf_nodejs.js" {
	const make: (o: { wasmBinary: ArrayBuffer }) => Promise<any>;
	export default make;
}
