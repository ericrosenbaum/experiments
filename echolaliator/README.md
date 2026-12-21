# Echolaliator

A from-scratch browser prototype of the [Echolaliator](https://www.ericrosenbaum.com/echolaliator):
it listens, cuts what it hears into phrases, tags each one, and when you pause
it answers with something you played or said earlier.

There are three versions, each at its own address:

| Address | What it is |
|---|---|
| `/` | The first version, everything in one place: answering modes you pick, loops, speech, memory files. |
| `chat/` | You make a sound, it makes a sound. It hears each sound as an envelope shape and a string of syllables, and answers for about as long as you did, nearly always with a sentence of its own: a random first-person sentence said in words built from your syllables, or in your own voice for words it has heard you say. Now and then it plays with your sound instead: rearranging, imitating, mocking, stuttering, glitching. |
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
| `chat/sentences.js` | the first-person grammar and the sentence generator (`makeSpeaker`) |
| `chat/lexicon-en.json` | about 10,000 English nouns, verbs, adjectives and adverbs, built by `tools/build-lexicon.mjs` |
| `chat/words.js`, `chat/words-worker.js` | speech recognition in a worker (Whisper tiny, via transformers.js) |
| `chat/pulse.js` | finding a beat in your onsets (`fitGrid`, `Pulse`) and measuring the round trip (`findLag`) |
| `looper/pattern.js` | pattern generators: drums, bass, chords, melodies, sung tunes laid on the grid, fills and solos |
| `looper/looper.js` | casting sounds to parts, the scheduler, changes over time, events, the bank and the grid |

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
lasts about as long as the sound it answers. About 85 times in 100 the answer
is a sentence; otherwise it is one of the other moves in the table, weighted
by the shape and the sequence of your sound (a blip or a struck sound leans
towards stutter and glitch, a steady or swelling one towards a question or
mockery, bursts towards imitation and rearranging). Three times in ten, the
end of an answer is also bent up into a question or put a few semitones out.

| Move | What it does |
|---|---|
| It says | a sentence of its own (below) |
| Imitation | your sound made again from pieces of older sounds: for each syllable the most similar piece (kind, pitch, length, brightness), at your times and loudness |
| Rearranged | your own syllables in another order; the silences stay put |
| Spliced | every other syllable swapped for one from another sound, or the front of yours with the back of another |
| Mockery | your sound with all of it, or more often part of it, one to three semitones too high or low |
| A question? | your sound sliding up at the end; if yours already went up, it comes back down as an answer |
| Stutter | one syllable caught and repeated two to four times before the rest |
| Glitch | bits stuck repeating, backwards, crushed, skipping, slowing down or missing |
| Gibberish | syllables from many sounds grouped into words, with no sentence behind them |
| Your words | words you have said at different times, put in an order of its own |

**Sentences (chat).** `sentences.js` holds a context-free grammar written in
the first person ("I VP", "my N VP3", "when I VP, I VP", "why do I VP?" and
so on). A sentence is made by expanding it at random, with rules that go
deeper made less likely the deeper it already is. Its open slots are filled
from `lexicon-en.json`. Verbs go only where they fit: one that takes an
object, takes none, takes "that ...", or takes "to ...". Sixty sentences are
tried and the one that would take closest to the length of your sound is
kept (a very short sound gets "Me?" or "I adjust."; a long one gets two or
three sentences). A word you have been heard to say is preferred for a slot
it fits, and sentences with your words in them are favoured.

To say the sentence, each word is your own recording of that word if there
is one. Otherwise it is a made-up word: one of your syllables for each
syllable of the English word, and the same made-up word every time that word
comes round, so it builds up a vocabulary. The sentence falls at a full
stop and rises at a question mark. The text is shown above the answer with
your own words underlined.

**The words (chat).** `tools/build-lexicon.mjs` builds the lexicon from
WordNet 3.1 (Princeton University): every word that WordNet's tagged texts
use as a noun, verb, adjective or adverb at least twice, which keeps the
commoner ones (4,800 nouns, 2,400 verbs, 2,300 adjectives, 600 adverbs).
Proper names, numbers and a list of offensive or upsetting words are left
out. Verb frames come from WordNet; verb forms and plurals from the
compromise library, at build time only.

**Hearing words (chat).** After an answer has started, the recording (if it has a
tone in it) is queued for the recogniser, which runs in a worker and sends
back words with times. Nothing waits for it. The words appear under your
sound when they arrive and are there for later answers. The model is about
70 MB and is downloaded once, on the first Start; it can be switched off in
Settings.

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
on the sound and the microphone; it is listening from then on. After that
there are no words but the pads': a round play/pause button whose ring is the
microphone level; bars for the loop's level; a wide Record pad; eight pads
for what it can be playing (groove, breakdown, drop out, bridge, big fill,
solo break, crazy solo, sample); and the speaker/headphones switch. Each pad
has a lamp: lit for what is happening now, blinking for what comes next (the
event it has chosen for the next loop, or a gap on its way, on Record).
Tapping a pad switches to it at once, not at the next loop. Record lights
while it is taking sound in; tap it to record now, and it lets go when you
stop. The bank, the grid and every setting are behind the settings button.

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
