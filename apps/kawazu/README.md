# kawazu

The Kawazu-Nanadaru loop bridge (Shizuoka, Japan) in 3D, drawn from an EqualTiles bundle of `kind: "surfels"` (SPEC section 7). Experimental: it runs locally and is not deployed.

- `surfel-worker.ts` reads the PMTiles by range, decodes Surfel Block v6 (`@ortho-earth/splat/surfel-block`) and puts every splat at its exact section 3 position.
- `surfel-tiles.ts` picks the orders on screen. A tile stays until all four children are ready.
- "Trees" hides class 64 only. The vehicle points of this area carry classes 3 to 5 on the bridge deck and piers, so hiding those would remove the bridge.

## 3D model

"3D model" hides the whole point cloud and shows `public/bridge.glb`, rebuilt part by part from the original vehicle point cloud (VIRTUAL SHIZUOKA 2019, sheet 08OF4060, JGD2011 zone VIII, orthometric heights). `bridge.json` holds its anchor and lowest height.

    python3 apps/kawazu/scripts/build-bridge.py apps/kawazu/scripts/bridge-axis.npz - apps/kawazu/public/bridge.glb

- Measured: centreline, height and cross slope (`bridge-axis.npz`, every metre), slab, girder and parapet sections, barriers, pier columns, legs and beams.
- Estimated: footing depth, cross-frame spacing, bearings, faces the scanner could not see.
- Approach roads: the south-east viaduct (250 m, up to the sheet edge) and the 70 m of road on the ground before the ring come from `bridge-approach.npz` (centreline, width, cross slope, rails and barriers measured). Its girders and pier shapes are estimated; the pier positions come from the beam ends in the airborne points.
- Ground: `bridge-ground.npz` is a 1.5 m grid from the airborne ground points (raised 0.17 m to match the vehicle points), blended into the map's terrain over the outer 24 m. The page cuts the map's terrain out along `cut` in `bridge.json`; a skirt and a tray below the terrain close the seam.
- Points within 0.5 m of the model lie at a median of 1.9 cm from it (90th percentile 9.3 cm): road 0.9 cm, piers 4.0 cm, footings 15 cm, approach road 0.5 cm. For display, not for inspection or design.
- Not modelled: light poles, signs, expansion joints, road markings and pier walkways.

## Data

The bundle is not in git. Put the source tiles (`{z}-{x}-{y}.mlt`, z 15 to 17, from Dorayaki's `dorayaki-kawazu`) in a folder, then:

    HPX_AUTHALIC=1 node sdk/splat/scripts/surfels-to-equaltiles.mjs <tiles folder> bake-out/hpx/kawazu-surfels --attribution="<credit line>"
    cd apps/kawazu && npm run dev

`?data=<url>/` reads another bundle.

Credits: point cloud by Shizuoka Prefecture, VIRTUAL SHIZUOKA (CC BY), processed; splats by [Dorayaki](https://github.com/dwg7/dorayaki).
