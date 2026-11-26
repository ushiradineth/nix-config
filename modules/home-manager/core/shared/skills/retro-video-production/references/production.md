# Narration and episode production

An episode answers one original, source-backed question. Use accepted models/style rather than
recasting everything. Resolve the script, narrator and motion tests before an expensive full render.
Visual-only work can continue while voice casting is open; do not call its timing locked. Choose the
smallest deliverable that exposes the unresolved decision: a voice comparison, short motion/contact
test or low-cost private animatic, not an unsolicited final episode.

## Voice casting

An unknown reference narrator's engine/provider/preset remains unknown. Pitch, ASR or a familiar
tone cannot prove identity. A rejected pilot voice must not silently return as a fallback. Respect
this project's actual casting decisions, not another project's choices.

The original local Kokoro comparison used identical 44-word text, comparable loudness and no music/
SFX: `af_bella` at 1.35, `am_fenrir` at 1.35 and `am_michael` at 1.45. Its `af_heart` pilot voice
had been rejected as a match. These are audition examples, not shipped voices, universal selections
or proof of the reference speaker's identity. Reuse an existing authorized pack when it answers the
question; otherwise use eligible stock candidates available in the target environment.

Approve an actual listened-to sample and record its hash, engine/revision, voice ID, settings,
language, pronunciation and license source. Check current asset and wrapper terms separately;
permission to use a stock voice is not a training-data or likeness audit. Do not clone unidentified
speakers, invent permission or connect a separately billed API without approval. Label any
authorized scratch speech unapproved and do not treat its timing as final audio lock.

## Audio owns timing

The approved script owns words and punctuation; Whisper supplies timing, not replacement dialogue.
Listen against the text and check technical pronunciation, omissions, additions, seams and clicks.
Reject ASR-invented words and unresolved script mismatches. Measure boundaries in WAV samples and
bind alignment/caption/cue records to the **actual WAV bytes**, settings and canonical text.

A regenerated WAV with the same script may have different timing. Re-align it, then rebuild every
affected caption, shot, action, sound cue, mix and export. Unchanged text or duration is
insufficient. Use one documented sample-to-frame conversion for the whole episode. One explicit
contract is half-open zero-based `[in, out)` ranges, `ceil(sample × fps / sample_rate)` cue starts,
Blender frame = output frame + 1, and `N = ceil(total_samples × fps / sample_rate)` frames. Pad the
tail with silence when needed rather than stretching speech. Check rounding boundaries, empty
intervals, gaps and overlaps. This example does not establish what the target pipeline already
implements.

Delivery FPS is distinct from stepped poses and camera easing. Do not inherit a pilot's rate by
accident, infer pose cadence from reference metadata or claim new frame/cue behavior works before it
is implemented and tested.

## Motion before final rendering

Use a representative short test to inspect anatomy under deformation, silhouette, texture crawl,
planted feet/paws, prop contact and clipping. Check hinge limits, fan direction and speed aliasing;
increasing an Euler value does not prove a fan visibly speeds up. Match camera perspective, cuts and
overlay readability to the profile. Keep explanatory graphics distinct from ordinary surfaces and
return to the normal world after a demonstration.

## Production boundaries

1. **Brief/rights:** one question, factual sources, original words and cleared inputs.
2. **Style/casting:** retain current acceptance; resolve new visual changes, motion and voice.
3. **Audio lock:** reviewed WAV, canonical words, measured segments and resolved cues.
4. **Private animatic:** full-duration low-cost cut with intended cameras, representative motion,
   captions and explanatory cues. Fix action/contact/texture problems here.
5. **Final render/edit:** locked dependencies and complete current frame inventory, then mix/export.
6. **Private review:** actual encoded-file technical checks and end-to-end phone/headphone viewing.
7. **Publication:** explicit approval for that reviewed file/platform, never an automatic build
   step.

Bind decisions to artifact hashes; a self-written `approved: true` is not user approval. Review
speech without masking music first, then check mix intelligibility/clipping, caption
readability/safe zones, facts and anonymity in pixels/audio/metadata. A valid MP4 does not certify
art, voice or rights. Supply actual preview/editable links and honest gaps, not promises about
production time or revenue.
