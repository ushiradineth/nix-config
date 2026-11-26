# Prove the actual asset and render

Use the target project's native Python/Blender checks. Read source and current manifests before
changing a threshold or rerunning a producer. A passing build does not establish the intended look.

## Lazy imported images

Blender can report `image.has_data == False` immediately after a valid GLB import. Access
`image.pixels` and dimensions to trigger loading; then verify nonzero width/height/channels, decoded
pixel count/values, packed data and material/UV binding. In tested 128×128 imports, pixel access
loaded the image and changed `has_data` to true. Check Closest interpolation after import for the 4x
profile. Do not re-download/repack from that pre-access boolean alone. Conversely, nominal
dimensions or `packed_file` alone do not establish a successful decode.

## Comparable scale measurements

Use the same mesh set, pose, modifiers, units and axes on both sides. Compare **evaluated
world-space mesh vertices**, including applicable instances, and record extrema and responsible
objects. Call `evaluated_get(depsgraph)`, `to_mesh()`, multiply vertices by evaluated
`matrix_world`, and clear the temporary mesh afterward. Update the view layer after pose/control
changes.

Transformed bounding-box corners are conservative and useful for camera framing, but are not the
same measurement. A tested gaming-set export appeared **3.468 mm** wrong against a **3 mm**
tolerance when source boxes were compared to imported vertices. Matching evaluated-vertex
measurements fixed the false discrepancy. Do not raise tolerance to 5 mm to hide it. If comparable
measurements still exceed the project's justified tolerance, diagnose the export rather than
declaring success.

Test local pivots with actual imported motion: close/open a laptop lid, verify its child geometry
moves around the bearing and inspect clearances without saving over the source. For a cat, sample
geometry around all four paw support points; one vertex at Z=0 does not prove four supported paws.

## Self-contained GLB images

`{"bufferView": 0}` only names an index. Minimum embedding proof:

1. Parse valid GLB header, declared length, JSON and internal BIN chunks.
2. Resolve required material → texture → image and its existing `bufferView`.
3. Reject external image URIs/backing buffers. Resolve the view to buffer 0 in the internal BIN;
   require a nonempty, nonnegative range inside both declared and actual byte lengths.
4. Decode those **exact image bytes**; inspect format/MIME, dimensions and metadata. A JSON key,
   packed flag or valid container is not an image decode.
5. Inspect the actual imported model's UVs, bindings, sampling and appearance.

Check document fields and decoded embedded-image metadata for private identifiers, absolute paths
and account details. Inspect pixels/audio too: metadata scans cannot detect a name painted into a
texture. Private provenance and distributable outputs have different disclosure boundaries. Test
missing/malformed BIN data, unresolved/out-of-range views, external buffers and private metadata.

## Invalidation and completion

| Change or event                                   | Required consequence                                                                                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| New WAV, even with the same script                | Re-align to canonical words; rebuild affected captions, sample/frame cues, animation/shot timing, mix and export.   |
| Scene/model/material/camera/render-setting change | Invalidate dependent plates, compositions and exports; preserve accepted versions separately.                       |
| Preview producer saves/rebuilds the scene         | Invalidate dependent render/export completion; it was not a read-only viewer.                                       |
| Render/export returns `CANCELLED` or fails        | Leave completion invalid, reject that output for this build and stop dependent export. An old file cannot stand in. |
| Old filenames or an old `complete` record remain  | Bind actual current input, scene and output bytes. Never pair a new scene hash with stale images.                   |

Mark work incomplete **before** starting. Use fresh scoped staging or remove expected stale outputs
only within the authorized build. Require operators to return `FINISHED`; inspect the actual output
inventory/hashes before promoting completion. Include relevant source, texture, audio, timing, scene
and setting fingerprints. Do not hand-edit generated records to bypass a failed job.

Reuse unchanged static geometry, cleared maps and independently current previews when dependencies
remain unchanged. New narration does not require rebuilding unrelated models. Preserve references,
pilots, auditions and approved packs unless replacement is requested. Check preservation hashes when
touching adjacent workflows.

## Final artifact checks

For the 4x profile, verify native dimensions and **exact** nearest-neighbor pixel blocks, with sharp
delivery-resolution captions. Check complete frame sequences, finite/grounded geometry, decoded
embedded textures and editable sources. Inspect an actual encoded video's dimensions/FPS/duration,
decodability, audio, caption timing, clipping and anonymous metadata; watch/listen end to end.
Separate technical checks, artistic acceptance, unresolved approvals and unrun checks. Skill
packaging or reasoning tests cannot prove a future model's, animation's or video's quality.
