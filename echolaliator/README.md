# Echolaliator

A from-scratch browser prototype of the [Echolaliator](https://www.ericrosenbaum.com/echolaliator):
it listens, cuts what it hears into phrases, tags each one, and when you pause
it answers with something you played or said earlier.

There are three versions, each at its own address:

| Address | What it is |
|---|---|
| `/` | The first version, everything in one place: answering modes you pick, loops, speech, memory files. |
| `chat/` | You make a sound, it makes a sound, for about as long as you did. Speak to it and it says new things made from pieces of what you have said, cut and joined only where the words have a clean break. For other sounds, and until it has speech to work with, it plays with the sound itself: rearranging its syllables, imitating, mocking, stuttering, glitching. |
| `looper/` | Headphones on. Every sound goes into a bank, is cut into notes, and is worked into a loop that never stops: drums with accents and ghost notes, bass, chords, a melody. |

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

Both are built from the pieces in `shared/` plus `analysis.js`.

| File | What is in it |
|---|---|
| `shared/audio-io.js` | the audio context, the microphone, and `play()`: a piece of a buffer with an envelope, a pitch shift and bends |
| `shared/tap-worklet.js` | microphone chunks stamped with their audio-clock time |
| `shared/segmenter.js` | the level gate that cuts the microphone into phrases |
| `shared/phrase.js` | a recording plus its measurements, its `cuts` (one per note, tightened to the attack) and its `tune` |
| `chat/chat.js` | the microphone, the conversation on screen, playback |
| `chat/syllables.js` | a recording as an envelope shape and a sequence of syllables (`syllabify`) |
| `chat/moves.js` | the ways of answering, and the rule that picks one (`choose`) |
| `chat/render.js` | a plan (pieces of recordings, each shifted, bent, reversed or crushed) made into samples |
| `chat/utter.js` | things you said as words with safe places to cut (`prepare`, `runsOf`), and new utterances made from them (`compose`) |
| `chat/align.js` | pinning known words to the audio (CTC forced alignment) |
| `chat/words.js`, `chat/words-worker.js` | speech in a worker: Whisper tiny for the words, wav2vec2 for where they are (via transformers.js) |
| `tools/validate-speech.mjs` | the round-trip check described below |
| `chat/pulse.js` | finding a beat in your onsets (`fitGrid`, `Pulse`) and measuring the round trip (`findLag`) |
| `looper/pattern.js` | pattern generators: drums, bass, chords, melodies, sung tunes laid on the grid, fills and solos |
| `looper/looper.js` | casting sounds to parts, the scheduler, changes over time, events, the bank and the grid |
| `looper/orbit.js` | the front panel's picture of the bank: each recording as a ring round the play button, its loudness wrapped once round and drawn outwards and inwards, coloured by pitch, turned so that the moment sounding is at the top; the microphone drawn round the play button |

**Answering on the beat (chat).** Microphone chunks carry audio-clock times, so
your onsets and its playback are on one timeline. They are offset by the round
trip (output delay plus input delay). Without headphones it measures that by
listening for its own answer in the microphone; with headphones, or with echo
cancellation on (iOS), it can only use the browser's estimate.

**What it hears (chat).** `syllabify` follows the level in 5 ms steps. Where
it falls silent is a *gap* (under a quarter of a second) or a *pause*. The
sounding stretches are cut at attacks, at brief dips in level, where a pitch
starts or stops, and at changes of note; anything over half a second is taken
in pieces. A syllable with a clear pitch for at least half its length is a
*tone* (with its pitch and whether it rises, falls or stays level). The rest
are noise: *tick* (short, bright), *thud* (short, dark), *hiss* (long, bright)
or *rumble* (long, dark). The envelope of the whole recording gets one word:
blip, struck, swelling, steady, arched, rippling or bursts. Both are shown
under each of your sounds.

**How it answers (chat).** Every answer is made only of your recordings and
lasts about as long as the sound it answers. If it has speech to work with,
85 times in 100 it says something (below). Otherwise it is one of the moves
in the table, weighted by the shape and the sequence of your sound.

| Move | What it does |
|---|---|
| It says | a new utterance made from pieces of things you said (below) |
| Imitation | your sound made again from pieces of older sounds: for each syllable the most similar piece (kind, pitch, length, brightness), at your times and loudness |
| Rearranged | your own syllables in another order; the silences stay put |
| Spliced | every other syllable swapped for one from another sound, or the front of yours with the back of another |
| Mockery | your sound with all of it, or more often part of it, one to three semitones too high or low |
| A question? | your sound sliding up at the end; if yours already went up, it comes back down as an answer |
| Stutter | one syllable caught and repeated two to four times before the rest |
| Glitch | bits stuck repeating, backwards, crushed, skipping, slowing down or missing |
| Gibberish | syllables from many sounds grouped into words, with no sentence behind them |

**Speech (chat).** After an answer has started, the recording (if it has a
tone in it) goes to a worker. Nothing waits for it; the words appear under
your sound when they are ready. Two models run there, about 165 MB together,
downloaded once on the first Start. English only. It can be switched off in
Settings.

1. Whisper tiny says what the words were.
2. wav2vec2 gives, for every 20 ms, how likely each letter is, and `align`
   finds the best path through those frames that spells the words in order.
   That gives each word a start, an end and a score (how sure the model is
   that those letters are there). If the average score is low the recording
   is taken not to be speech.
3. `prepare` puts the cut between two words at the quietest point between
   them, and calls the cut *clean* if the level there dips well below both
   words and both words score well.
4. `runsOf` lists every stretch of one to six words that starts and ends at
   a clean cut. A word on its own must be at least four letters and 0.3 s.

Whisper's own word times are not used. On short recordings they came out a
third of a second or more late, with end times running far past the end of
the recording, so every cut landed in the next word.

**Saying something new (chat).** `compose` tries 120 combinations of one to
four runs and keeps the best: close to the length of your sound, starting
with the start of something you said and ending with the end of something,
joined on a shared word where it can ("... I had to" + "to do that"), with
no run following the one it followed originally, nothing said twice, and
words it has used lately counted against it. The runs are brought to one
loudness and played with 70 ms between them, untouched otherwise. The text
is shown with a mark at each join.

**Checking it (chat).** `tools/validate-speech.mjs` runs the same code on
recordings: transcribe, align, cut, put back together, and transcribe again
with a larger recogniser (Whisper base). On seven public clips (290 words,
five speakers):

| | words heard right |
|---|---|
| cut at Whisper's word times, put back in order (the old way) | 63% |
| the same with runs of 2 to 4 words shuffled | about 20% |
| every word cut at aligned boundaries, put back in order | 83% |
| new utterances from `compose` | 81% |
| answers the chat itself played in a browser run (12 answers, 128 words) | 80%, half of them word for word |

Part of what is missing is the first transcription's own mistakes (it writes
"am I fellow" where the larger model hears "my fellow") and spellings ("want
to" for "wanna"). Single words shuffled stay hard to make out (about 40%),
which is why it works in runs.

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
| Sample | one recording with a lot going on in it is played just as it was recorded, or cut up and scratched in rhythm, while the band stops or thins out |
| Stop-time | the end of the loop is left silent for you: the last beat, or a hit and then two beats or a bar of silence |

A sound recorded during a breakdown or drop-out brings its part straight back in.

**When it listens (looper).** There are two ways of working, chosen at the
start and under "Listening through":

- **Speaker.** The loop plays out loud, so it records only while it is silent:
  when stopped, in the silences stop-time leaves ("Gap for you"), and when you
  press Record, which silences the loop (it keeps time) until the recording is
  done.
- **Headphones.** It records whenever you make a sound.

There is no fixed threshold: it follows the level of the room and keeps what
stands out from it. With headphones the line on the meter shows that level
and can be dragged. A recording is never longer than one loop. A new sound is
given its part at once; every other change waits for the loop to come round.

**Cutting a recording up (looper).** `makePhrase(..., { fine: true })` cuts at
every attack, every rise in level and every change of note, and breaks long
stretches into pieces. A part keeps up to four pieces: drums play their quiet
hits with the others, bass and melody play each note with the piece nearest
in pitch, and an unpitched melody takes its pieces in turn. Chords need a
piece with a held note in it and play a little of what surrounds that note.

**Keeping the recording recognisable (looper).** Notes are moved by octaves
to sit within half an octave of the pitch a piece was recorded at; a melody
note within a semitone, or more than a major third away, is played unshifted
(a bass sound recorded high comes down one octave), and most melody notes are written
onto pitches the sound was recorded at. Every hit plays more of the recording
than it needs: drums run on past their attack, bass and melody notes run on
into whatever came next, and a chord starts at the sound's own attack and
rings on after its held note.

**Chords (looper).** A chord pattern has a main shape of two to five notes
(fifths, shells, triads plain and open and suspended, sevenths, sixths, added
ninths, stacked fourths, now and then a cluster) and a second colour. Each
chord takes the inversion nearest the one before it. From hit to hit the
voicing drops a note, turns over, takes the other colour or gains a note,
and some patterns roll their chords like a strum. The more notes, the quieter
each one. Voicings and rhythm are rewritten as one of the changes over time.

**The front panel (looper).** The page opens on "Tap to start", which turns
on the sound and the microphone. Then, top to bottom: a dice button (new
chords, and a new sound and pattern for every part), the round play/pause
button, and a start-again button (throws away every sound, puts the settings
back and records a first sound); bars for the loop's level; a wide Record
pad; eight pads for what it can be playing and a wide Build + drop pad; and
the style button. Each pad has a lamp: lit for what is happening now,
blinking on the beat for the last four beats before something it has chosen
starts. Tapping a pad switches to it at once. The bank, the grid and every
setting are behind the settings button. Settings are not kept between visits.

**When it records (looper).** There is one way of working, whatever the
sound comes out of. It records until it has a first sound, in the gaps it
leaves by itself, and when you tap Record, which silences the loop and lets
go when your sound ends. The ring round the play button shows the microphone
level only while it is recording.

**Keeping what it plays (looper).** "Record what it plays and hears" in the
settings records the output (after the limiter), and the microphone for as
long as it is taking a sample (the first sound, Record, a gap), so the file
holds each sound going in and what became of it, to an .m4a, or a .webm where the
browser cannot make one; Save hands it to the share sheet or downloads it.

**Headphones (looper).** On iOS, out of the loudspeaker, the microphone has
to be opened with echo cancellation, which is voice processing and loses
sounds that are not speech. When the list of microphones shows headphones,
it is reopened without. With more than one microphone there is a chooser in
the settings: the phone's own is usually better than a headset's.

**As an iOS app (looper).** `ios/` holds a native shell for the looper, so it
can play with the screen locked: see `ios/README.md`.

**Styles (looper).** The style button steps through five, and with "Style
changes by itself" on it moves on now and then (the button's lamp blinks
first). A style is a tempo, its own pattern writers (`STYLE_GEN` in
`pattern.js`) and a treatment for each part (`STYLES` in `looper.js`, effects
in `fx.js`):

- Electro: what it always did.
- Dubstep (140): half-time drums, and a bass of long notes, tripled and
  distorted, whose filter opens and shuts at a speed that changes from note
  to note, some of them ending in a dive of one or two octaves.
- Dub (76, triplet swing): kick and rim together on the third beat, chords
  chopping the off-beats, a bass that plays a short tune and leaves room, and
  a few melody notes thrown into an echo that feeds back and does not quite
  keep time.
- Ambient (72): soft irregular ticks in a figure that repeats, long chords
  and bass notes that swell in and ring in a hall, a slow high melody.
- Minimal (132): a steady pulse, a short figure going round against the bar,
  chords repeated in a swell. It starts with two parts and the rest come in
  one by one; over time the figure gains notes and slips a step at a time.

A note longer than the piece of recording that plays it goes round a loop
made from the piece: a second or two of its held note if it has that much,
otherwise 1.2 seconds built from overlapping grains of what there is. In
Ambient each long note also swells and sinks, with a filter that opens and
closes over it (`SHAPES` in `looper.js`).

`looper/about.html` (the info button in the settings) explains all of this
for musicians, with diagrams drawn by `about.js`.

**Build + drop (looper).** Everything stops but a snare roll that doubles up
and climbs and a rising melody, while the bottom of the sound is filtered
away; two steps of silence; then everyone at once with the bass wobbling and
starting on a dive, for a few loops, ending in a breakdown.

**The first recording (looper).** The first sound is the whole band for a
while, so it is kept back until it is two seconds long or has three notes in
it; sounds made meanwhile are joined on. If nothing more comes for five
seconds it makes do with what it has.

**How busy (looper).** Five levels: Bare, Sparser, Sparse (the default),
Medium, Busy. The two sparsest are the sparse pattern with most of its notes
taken out: two notes a bar per drum and melody and one held bass note and
chord at Sparser; one note a bar at Bare. The default tempo is 100.

**Crazy solo accents (looper).** The crazy solo plays its accented and held
notes with a second sound, from a different recording when there is one.

**Testing the looper end to end.** `looper/test/harness.html` feeds a
synthesised recording in through the microphone path, plays a fixed sequence
of events with a seeded random generator, renders the result with an
OfflineAudioContext and compares it, second by second, with
`looper/test/expected.json`: which sounds were started (exactly) and the
level of the audio (within a few percent). Open the page to run it and to
listen to the render, or run `node tools/looper-harness.mjs` (add `--update`
to accept the new output after a change that is meant to alter the sound).
It also reports how long the audio of each style takes to render.
