---
name: retro-video-production
description:
  Use when producing or reviewing reference-led retro-game 3D explainers, PS2-inspired Blender model
  studies, visible 4x pixel renders, or their local narrator auditions and GLB/media verification.
  Not for unrelated Blender work, ordinary video conversion, UI pixel art, general audiobook
  casting, or identifying an unknown speaker.
---

# Retro video production

Make an original textured world, not a smooth product render with a pixel filter.

## Establish this project's contract

Read [project setup and approvals](references/project.md). Find the actual brief, reference roles,
approved artifacts, tool versions and producer/check commands. This shared skill supplies guidance,
not a renderer, model library or approval. Never transfer another project's decisions into this one.
Preserve existing acceptance without promoting a static model into an approved rig, motion test,
narrator, full episode or publication. A technical pilot is not automatically a style master.

For the proven **4x look**, start with **180×320** native 3D plates, enlarged exactly **4x to
720×1280** using nearest-neighbor sampling; composite sharp captions afterward. Use 128×128
Closest-sampled color maps, perspective coverage, Blender 4.5 Eevee with one temporal render sample,
filter width `0.01`, ray tracing off, and 16 shadow rays. These are tested starting values, not
historical console rules or universal user approval. Retain an approved different profile. Verify
delivery FPS separately from pose cadence; do not inherit an old pilot's rate or silently relabel
its output.

## Choose the requested deliverable

- **Models or visual revisions:** read [modeling](references/modeling.md). Inspect real references,
  then silhouette, anatomy, UV surfaces, perspective and contact at native resolution. A
  photographed face on a ball, inflated anatomy or missing material detail cannot be fixed by
  downsampling. Deliver editable `.blend`/self-contained GLB files and primary/side/detail previews,
  then check the models together at real scale. Do not launch a whole episode for a model request.
- **Narration or an episode:** read [production](references/production.md). Keep unknown speaker
  identity unknown; audition permitted stock voices rather than cloning or guessing a preset.
  Unselected auditions do not lock timing. Measured, reviewed audio owns captions, cuts and cues.
  Test deformation, mechanical motion and contact before final rendering.
- **Export, timing or render failures:** read [verification](references/verification.md) before
  replacing assets or loosening tolerances. Blender images load lazily; compare evaluated
  world-space vertices; resolve embedded images to actual internal bytes. Invalidate completion
  before work. `CANCELLED`, old filenames and an old `complete` record cannot certify new outputs.

Respect the brief's anonymity: a folder name is not a video brand. Keep private names, local paths
and account details out of distributable output. Record source rights and modifications privately;
do not copy reference assets or clone unidentified speakers. Use existing tools and cleared assets;
ask before separately billed services, new spending or publication. Generators are not viewers.

Finish with links to actual previews/editable files, checks performed and the next unresolved
approval. Technical validity proves neither artistic acceptance nor permission to publish.
