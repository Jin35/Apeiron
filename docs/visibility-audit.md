# Visibility audit

Recorded on the smartphone pack (205 nodes) at main `24597b9`, zooming toward the camera on a desktop window. Paint alpha is the visibility band times the zoom fade times the level plan. Positions do not depend on scale.

## How a node becomes active

`buildLevelPlan` in `packages/core/src/levelFade.ts` collects every object that some `fadeInOf` names. That object is a portal. It is entered once `camera.scale / fit` reaches the start of its children's fade (1× its own opening fit).

On main, the active portal is the entered one whose centre is nearest the viewport centre (`nearestPortal`, `levelFade.ts` lines 77 and 240–252). An equal distance uses the smaller id. The store and the renderer move a repeated portal's box to the copy nearest that centre before the plan runs (`store.ts` `focusedBox`, `render.ts` `levelOpacity`).

The active portal keeps its own fade curve. Every other sibling takes the furthest-along curve (`factorsFor`, lines 108–119), so a plate that finished earlier holds the rest of the level at 0. Children of any other entered portal are set to 0 in one step (`factorsFor` lines 101–103, `belongsToBlocked` lines 230–236).

## Visibility band

`visibilityAlpha` (`packages/core/src/visibility.ts` lines 14–27) is 0 outside `[minScale, maxScale]` and fades in log scale across about 35% (`LOG_FADE`) at each edge. At the edge itself the fade has already reached 0, so the wall is not a jump from 1 to 0.

PR #41 extended the carbon atom past the camera ceiling (`MAX_SCALE * 1.35`) because a band that ends on the ceiling finishes its fade exactly where the camera stops. PR #42 applies that same extension to every node already at the ceiling (`generate-hierarchy.ts` `extendCeiling`). The pack band itself is `{ minScale: 0.02, maxScale: 10000 }` (`data/overrides.json`), and `treeLayout.ts` raises `maxScale` to at least `(1280 / worldSize) * 2` (line 220) so a small node is still in band when it fills the screen.

Those bands stay fully open across the whole camera zoom (about ×4 to ×50). Appearance there is the level plan, not the band. Repeat-copy focus only moves the box the plan uses to pick a portal; it does not move the drawn copies. A wide band means many portals are entered at once, so the nearest-centre rule can switch the active subtree while the old one is still fully in band.

## The five symptoms

1. **Antenna band over the camera and battery.** `antenna-bands` is a child of `midframe` (7.65 mm, since PR #42). Its scatter region is `count / density` ≈ 151 mm on a side (`generate-hierarchy.ts` `stampRepeats`), which is wider than the midframe. The labelled copy sat at world `(−4.77, −10)`, on the camera's bottom edge and the battery's top. Pack data.

2. **A second camera image.** `camera-module.webp` is stored on one node. A headless draw from ×8 to ×42 calls `drawImage` for that src once per frame. The image fades out with the midframe's sibling curve by about ×12 (it is still partly visible around ×10), then the portal switch puts it back at nearly full opacity when the camera's fit is crossed (about ×31). That second showing is the same sprite, not a child with a copied image. Core.

3. **Zooming into the antenna snaps to the camera close-up.** On a 1280×800 window the logic board's centre is closer to the camera centre than the midframe's, and its fit is about ×25. `nearestPortal` makes the logic board active, `belongsToBlocked` sets the antenna to 0 in one frame, and at the camera's fit (about ×31) the camera becomes active and its own curve restores it from 0 to about 0.97 in one frame. The children (image sensor, stabiliser, lens stack) appear with that switch. Core.

4. **The camera image disappears around ×41.6.** After the pop back in at about ×31, the camera's own 1×–1.6× fade is the only thing removing it. On 1280×800 that fade runs from about ×31 to ×49; ×41.6 is `fit × 1.35`, inside the fade, with the grey child squares already on screen. The instant part is the portal switch, not `visibilityAlpha`: the camera's band is still 0.02–10000. Core for the jump; the band is not a hard cut.

5. **Zooming out around ×23.8 snaps back to the antenna.** Leaving the logic board's fit (about ×25, or ×23.8 on a slightly shorter window) makes the midframe active again and sets the antenna from 0 back to 1 in one frame. Same switch as symptom 3, in reverse. Core.

## What changed where

Pack (`packages/pack-smartphone`): a scatter region more than 1.5× its parent is seated as a row on the parent's inner edge (`seatOverflowingScatters`). The six antenna copies sit on the midframe's right edge, inside the frame, clear of the camera and the battery. A region only slightly larger than its parent is clipped in place. Label fallbacks are clamped inside the parent (`clampInside`). Bands were already wider than a 35% fade on both ends; the new test walks each edge and rejects a one-step drop. No second camera sprite was in the data.

Core (separate change): the active portal is the smallest entered part that contains the focus. A part the focus is inside keeps its own curve before it is active, so a finished sibling cannot blank it and pop it back. Children of a plate the focus is still inside fade out over the active range instead of dropping to 0.
