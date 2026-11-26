# Project setup and approvals

This bundle is shared across projects and runtimes. It contains no production media, asset library,
speech models, Blender installation or project-specific scripts. Read the target repository's
nearest guide and README before choosing commands. An example path, proposed manifest or historical
result is not an implemented interface.

## Establish the current state

Find the brief, reference catalog, accepted profile/model previews, voice decisions, technical
reports and canonical producers. If something exists, inspect it rather than asking the user to
reconstruct it. Ask only for missing intent, authority or access. Distinguish these decisions:

| Decision                                    | Does not imply                                                   |
| ------------------------------------------- | ---------------------------------------------------------------- |
| Pixel strength, material/camera treatment   | Model anatomy, animation cadence or delivery FPS approval        |
| Static model/gallery acceptance             | Character skinning, deformation-safe topology or motion approval |
| Editable pivot or successful GLB round-trip | An approved animation or complete character rig                  |
| Narrator audition acceptance                | Reviewed full WAV, pronunciation or final timing lock            |
| Technically valid private export            | Artistic, factual, rights or publication approval                |

User decisions bound to actual artifacts take precedence over stale generated “pending” fields.
Preserve that acceptance; do not require the same review again. Keep later decisions separately
rather than hand-editing generated completion/approval manifests. Do not import the original
prototype's approvals, filenames or scripts into an unrelated project.

Assign one primary visual reference. Use secondary clips for their documented technique or an
explicit variant, not an average of incompatible styles. Delivery dimensions/FPS do not identify the
source's internal render grid, pose cadence, engine, asset authors or voice provider. Reference
frames are research material, not licensed production assets; preserve the originals.

## Proven 4x starting profile

Use this when continuing an accepted 4x direction or preparing a small comparison, not to override a
different accepted look:

- 180×320 native plates at 100%, enlarged exactly to 720×1280 with nearest neighbor; sharp captions
  and explanatory graphics composited at delivery resolution.
- Blender 4.5 Eevee: one temporal render sample, filter width `0.01`, ray tracing disabled, and
  shadow ray/step counts of 16. Verify equivalent settings if the installed Blender version differs.
- Color maps usually 128×128, sRGB and Closest; numerical maps Non-Color. Diffuse-dominant surfaces
  around `0.85` roughness, restrained specular and local screen emission.
- The tested study stage used Standard/None, exposure `-0.1` and a 50 mm perspective camera. Test
  changes against the chosen evidence; these values are not a requirement for every asset.
- No mandatory motion blur, heavy DOF, CRT, affine warp or vertex jitter. “Retro” is not hardware
  emulation, and a pixel filter cannot repair unsuitable models or materials.

The original prototype proposed a new 30 fps master while its pilot implemented 24 fps. That
proposal is not a default FPS change for other projects. Retain an accepted rate; otherwise settle
the delivery target, implement it and verify the actual encoded file. Test pose/camera cadence in
motion rather than inferring it from stream metadata or static acceptance.

## Find the canonical owners

Identify where this repository owns canonical words/factual sources, narration/settings/measured
segments, script-aligned transcription, model geometry/materials, camera/animation, captions/audio
mix/export and verification. Reuse those owners, not a second parallel pipeline. Separate editorial
inputs from generated timing and completion records. Do not invent command flags from a design spec.

Use the project's documented test/lint/format commands. Use native Blender reimport checks for
actual GLBs and real media checks for an encoded video. A pilot check does not certify a new
episode, and a Python test suite does not establish visual quality. Tools and caches belong in the
project; do not install global plugins or billed services merely to follow a guide.

**Generators are not viewers.** A `--preview` command may rebuild and save the production scene,
invalidating animation export. Dated model, pixel and audition generators may overwrite accepted
packs. Assembly/verification commands may write reports too. Trace their effects before invocation;
inspect existing previews or use a separate scoped output location when preserving accepted work.
