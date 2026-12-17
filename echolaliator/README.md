# Echolaliator

A from-scratch browser prototype of the [Echolaliator](https://www.ericrosenbaum.com/echolaliator):
it listens, cuts what it hears into phrases, tags each one, and when you pause
it answers with something you played or said earlier.

There are four versions, each at its own address:

| Address | What it is |
|---|---|
| `/` | The first version, everything in one place: answering modes you pick, loops, speech, memory files. |
| `chat/` | You make a sound, it makes a sound. It picks how to answer from the kind of sound you made, says why, and answers on your beat when it finds one. No loops, no speech recognition. |
| `looper/` | Headphones on. Every sound goes into a bank, is cut into notes, and is worked into a loop that never stops: drums with accents and ghost notes, bass, chords, a melody. |
| `speakerphone/` | It plays your own sounds back, and you tell it out loud how to change what it plays. Speech recognition, then a language model that rewrites a small audio patch. |

No build step: open `index.html` from any static server (the microphone needs
https or localhost). Speech recognition uses the browser's own recogniser, so
it needs Chrome, Edge or Safari.

| File | What is in it |
|---|---|
| `main.js` | microphone capture, phrase segmentation, the bank, playback, commands, UI |
| `analysis.js` | per-phrase DSP: onsets, pitch, key, pulse, brightness, roughness, and the 7-axis "feel" vector |
| `respond.js` | the answering strategies (`MODES`) and the rhythm-pattern builder; add a mode here |
| `lexicon.js` | words mapped into the same feel vector, so speech and music can be compared |
| `speech.js` | wrapper around the browser speech recogniser |
| `capture-worklet.js` | forwards microphone audio to the main thread |
| `clap.js`, `clap-worker.js` | optional CLAP model (sound and text in one embedding space), run in a worker via transformers.js |

## CLAP

Choosing "By meaning" loads the CLAP model the first time (about 160 MB,
`Xenova/clap-htsat-unfused`, quantised, from Hugging Face; the browser caches
it). With it loaded:

- every phrase gets a sound embedding, and its words (if any) a text embedding;
- **By meaning** embeds what you say or type and answers with the closest
  sound ("not ..." / "the opposite of ..." answers with the least close one);
  a played phrase is answered with the phrase that sounds most alike;
- phrases get two feeling words, chosen from `FEEL_WORDS` in `lexicon.js`
  relative to the rest of the memory, so they shift as it grows.

While it loads, or if it fails, By meaning falls back to the hand-made lexicon.

## Memory files

"Save memory to a file" (More options) writes one JSON file holding every kept
phrase as 16-bit audio plus its words. Loading one re-analyses each phrase and
adds it to what is already there.

## The chat and the looper

Both are built from the pieces in `shared/` plus `analysis.js` and (chat only) `clap.js`.

| File | What is in it |
|---|---|
| `shared/audio-io.js` | the audio context, the microphone, and `play()`: a piece of a buffer with an envelope, a pitch shift and bends |
| `shared/tap-worklet.js` | microphone chunks stamped with their audio-clock time |
| `shared/segmenter.js` | the level gate that cuts the microphone into phrases |
| `shared/phrase.js` | a recording plus its measurements, its `cuts` (one per note, tightened to the attack) and its `tune` |
| `chat/chat.js` | the moves (`MOVES`), the rule that picks one (`choose`), playback, the conversation |
| `chat/pulse.js` | finding a beat in your onsets (`fitGrid`, `Pulse`) and measuring the round trip (`findLag`) |
| `looper/pattern.js` | pattern generators: drums, bass, chords, melodies, sung tunes laid on the grid, fills and solos |
| `looper/looper.js` | casting sounds to parts, the scheduler, changes over time, events, the bank and the grid |

**Answering on the beat (chat).** Microphone chunks carry audio-clock times, so
your onsets and its playback are on one timeline. They are offset by the round
trip (output delay plus input delay). Without headphones it measures that by
listening for its own answer in the microphone; with headphones, or with echo
cancellation on (iOS), it can only use the browser's estimate.

**The model (chat).** CLAP loads when the page opens. It is used only for the
occasional "By ear" answer, and only if it is quick enough on the device.

**Hearing a new sound straight away (looper).** The scheduler reads each step
about a tenth of a second before it sounds, so a part recast to a new sound
changes on this pass of the loop. If that part has nothing written in the next
few steps, one extra hit is dropped in.

**Events (looper).** On top of the small changes, the looper plays events: it
picks them itself ("Events by itself") and each has a button. One runs at a
time. An event is a list of things to do at given steps plus the set of parts
that are silent meanwhile (`begin`, `at` and `EVENTS` in `looper.js`).

| Event | What happens |
|---|---|
| Breakdown | down to one or two parts (often the kick, or kick and snare) for a couple of loops, then one part back per loop |
| Drop out | one or two parts sit out for two to four loops |
| Bridge | two or four loops of an earlier, quite different loop it remembers, then straight back to where it was |
| Big fill | at the end of a loop two parts play something fast together and the rest stop; by default every second loop |
| Solo break | the melody improvises for a few loops, alone or over one drum: runs, arpeggios, silences, stretches outside the key |
| Stop-time | the end of the loop is left silent for you: the last beat, or a hit and then two beats or a bar of silence |

A sound recorded during a breakdown or drop-out brings its part straight back in.

**When it listens (looper).** With "Listen only in the gaps" on (the default),
the microphone is ignored while the loop is sounding. It records when the loop
is stopped and in the silences stop-time leaves, which come round every few
loops ("Gap for you"). The microphone button is green while it is taking in
sound and amber while it waits. A recording is never longer than one loop.

**Cutting a recording up (looper).** `makePhrase(..., { fine: true })` cuts at
every attack, every rise in level and every change of note, and breaks long
stretches into pieces. A part keeps up to four pieces: drums play their quiet
hits with the others, bass and melody play each note with the piece nearest
in pitch, and an unpitched melody takes its pieces in turn. Chords need a
piece with a held note in it and play a little of what surrounds that note.

## The speakerphone

You make a sound, it answers with your own sounds, and anything you say is
also read as a possible instruction: "play everything backwards", "put some
reverb on it", "make a chord out of my highest notes". The instruction stays
in force until the next one.

| File | What is in it |
|---|---|
| `speakerphone/speakerphone.js` | the conversation: listening, the speech recogniser, asking the model, playing, the bank as a file |
| `speakerphone/patch.js` | the patch language: what a patch is, every step (`OPS`), the text the model is given about it (`DOCS`) |
| `speakerphone/dsp.js` | the signal processing itself, as plain functions on arrays of samples |
| `speakerphone/brain.js` | the request to the model, its instructions and examples, and the few words understood without a model |

**A patch** is JSON: `{ max_seconds, steps: [{ op, ...settings }] }`. The
steps work on a list of clips. `pick` fills the list from the bank (whole
recordings or single notes; newest, highest, loudest, random, ...), effect
steps change each clip (reverse, speed, pitch, stretch, tune, filter, delay,
reverb, chord, melody, `formula` for a hand-written per-sample effect, ...),
list steps cut up and reorder (chop, shuffle, sort, take, vary), and combining
steps make one clip (join, mix, loop, pattern, and the branching `layer`,
`seq`, `chance`, `choose`). The patch is run afresh for every answer, and the
result is one clip, never longer than `max_seconds` (8 unless you ask; 30 at
most). The model can only write patches, so all it can ever do is play your
recordings back.

**The turn.** It listens, then answers, and ignores the microphone while it
plays. When a phrase ends and the recogniser heard words, it waits for them
(up to 1.2 s), sends them to the model with the current patch, the last few
turns and a summary of the bank, and waits for a new patch or a "no change".
A phrase with no words is answered straight away. The spoken instruction is
itself kept as a sound. The states are listed at the top of `speakerphone.js`.

**What understands you.** Chosen in Settings:

- *A small model on this device* (the default; `local.js`, `local-worker.js`,
  `tools.js`). LFM2.5 350M or FunctionGemma 270M, run with transformers.js on
  WebGPU. Models this small cannot write a patch, so they are given a dozen
  simple functions (`choose_sounds`, `add_effect`, `change_pitch`, `chop_up`,
  `make_chord`, ...). The calls edit a handful of settings and `compile` turns
  the settings into a patch. `applyCalls` repairs their usual slips (a known
  word passed to the wrong function, "an octave" answered with 2 semitones).
  Nothing leaves the device.
- *A Claude model* (`brain.js`). Writes whole patches, so it can combine every
  building block. There is no server: the page calls the Anthropic API from
  the browser with a key pasted into Settings (kept in `localStorage`). Only
  the words go to the model, never audio.
- *Nothing.* A few plain words (`byKeyword` in `brain.js`), which also cover
  for a model that is still loading or that called nothing.

How the small models did when tried (26 and 28 spoken instructions, run on a
CPU with the 4-bit files unless noted; "right" in the first column means the
right function, in the second the right function and values):

| Model | Download | Right function | Exactly right, unseen phrasings |
|---|---|---|---|
| FunctionGemma 270M, 4-bit | 426 to 800 MB | 6 of 26 | |
| FunctionGemma 270M, full precision | 570 MB as 16-bit | 15 of 26 | |
| Qwen3 0.6B | 920 MB | 12 of 26 | |
| LFM2 1.2B Tool | 1.2 GB | 15 of 26 | |
| LFM2.5 350M | 255 MB | 20 of 26 | 14 of 28, with examples in the prompt |

FunctionGemma is meant to be fine-tuned on the functions it will call, and
that is the likely way to make this dependable. `speakerphone/finetune/` has
what a run needs: about 9000 made-up spoken instructions with the right
calls, a hand-written test, the training script, the conversion to the files
the browser loads, and a notebook for Colab. See its README. The result goes
on Hugging Face and its name into Settings ("Your fine-tuned FunctionGemma").

**The functions** are listed on the page itself, under "What to say": each
one with its settings, the values they take and things to say, then how they
combine and the order they are applied in. That sheet is built from
`tools.js` (`TOOLS`, `HELP`, `RULES`, `CHAIN`), so it cannot drift from what
the model is given.

**The listening level** sets itself (`followRoom` in `speakerphone.js`). The
room's noise is taken to be the quietest tenth of the last three seconds, and
a sound counts when it is 10 to 18 dB above that, more when the noise is
uneven. Once a sound is under way it has to stay within 30 dB of its own
loudest moment. Dragging the mark on the meter sets the level by hand, and a
checkbox in Settings hands it back.
