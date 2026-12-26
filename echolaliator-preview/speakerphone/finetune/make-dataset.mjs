// Makes the training data for fine-tuning FunctionGemma on the speakerphone's
// functions: made-up spoken instructions, each with the calls it should
// produce. Run with `node make-dataset.mjs`; it writes data.jsonl (one
// { split, said, calls } per line) and tools.json (the function declarations,
// straight from ../tools.js, so the two cannot drift apart).
//
// Splits: "train"; "eval" (phrasings never seen in training, made the same
// way); "test" (written by hand in handwritten.mjs, the number to trust).
//
// If you change a function in tools.js, change the phrases here to match,
// run this again, and train again.
import fs from 'node:fs';
import { TOOLS } from '../tools.js';
import { HANDWRITTEN } from './handwritten.mjs';

const SIZE = 9000;
let seed = 20261217;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const any = (a) => a[Math.floor(rnd() * a.length)];
const call = (name, args = {}) => ({ name, args });
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const num = (n) => (n <= 12 && Number.isInteger(n) && rnd() < 0.5 ? WORDS[n] : String(n)); // the recogniser writes numbers either way

// ---------- which sounds ----------
const WHICH = {
  newest: ['the last one', 'my latest sound', 'the newest sound', 'the most recent one', 'what I just played', 'the last thing I did', 'only the latest', 'the one I just made', 'just the newest'],
  everything: ['everything', 'all of it', 'all the sounds', "everything you've heard", 'the whole lot', 'all of them', 'all my sounds together', 'every sound so far', 'the whole bank', 'everything I have given you', 'all the recordings'],
  highest: ['the highest sound', 'the highest note', 'my highest note', 'the highest pitch you have', 'the top note', 'the highest one', 'the highest thing you heard', 'whatever was highest'],
  lowest: ['the lowest sound', 'the lowest note', 'my lowest note', 'the lowest pitch you have', 'the bottom note', 'the lowest one', 'the deepest sound you heard', 'whatever was lowest'],
  loudest: ['the loudest sound', 'the loudest one', 'my loudest sound', 'the loudest thing you heard', 'whatever was loudest', 'the biggest sound'],
  quietest: ['the quietest sound', 'the quietest one', 'the softest sound', 'the quietest thing you heard', 'my softest one', 'whatever was quietest'],
  longest: ['the longest sound', 'the longest one', 'my longest recording', 'the longest thing you heard', 'whichever went on longest'],
  shortest: ['the shortest sound', 'the shortest one', 'my shortest recording', 'the shortest thing you heard', 'the briefest one'],
  random: ['a random one', 'a random sound', 'any sound', 'one at random', 'some random sound', 'any old one', 'whichever, pick one', 'a different one each time'],
};
const WHICH_FRAMES = ['play {x}', 'use {x}', '{x}', 'give me {x}', 'I want {x}', 'switch to {x}', "let's hear {x}", 'just {x}', 'only {x}', 'play me {x}', 'answer with {x}', 'go with {x}'];
const which = () => { const w = any(Object.keys(WHICH)), x = any(WHICH[w]), f = any(WHICH_FRAMES); return { key: f + x, said: f.replace('{x}', x), calls: [call('choose_sounds', { which: w })] }; };

// ---------- effects ----------
// whole phrases, and the noun used in "a lot of ..." and "no more ..."
const FX = {
  reverse: [['play it backwards', 'backwards', 'reverse it', 'in reverse', 'flip it around', 'play that in reverse', 'make it go backwards', 'run it backwards', 'back to front', 'reversed'], []],
  reverb: [['put some reverb on it', 'add reverb', 'reverb', 'make it sound like a cathedral', 'a big room sound', 'give it some room', 'make it sound like a big hall', 'some hall reverb', 'wash it in reverb', 'make it sound far away', "like it's in a cave", 'put it in a church'], ['reverb', 'room sound']],
  echo: [['add some echo', 'echo', 'put a delay on it', 'delay', 'make it echo', 'some slapback', 'repeat it like an echo', 'a delay effect', 'give it an echo', 'make it bounce back'], ['echo', 'delay']],
  distortion: [['distort it', 'add distortion', 'make it crunchy', 'fuzz it up', 'overdrive it', 'make it dirty', 'make it gritty', 'some fuzz', 'crank the gain', 'make it sound blown out', 'run it through a fuzz pedal'], ['distortion', 'fuzz', 'overdrive']],
  lowpass: [['make it muffled', 'low pass filter', 'low pass it', 'take the highs off', 'make it sound underwater', 'roll off the top end', 'make it darker', 'dull it down', 'cut the treble', 'filter out the high end', "make it sound like it's next door", 'put a blanket over it'], ['low pass', 'muffling', 'low pass filter']],
  highpass: [['high pass filter', 'high pass it', 'make it thin', 'cut the bass', 'take out the low end', 'make it tinny', 'like a telephone', 'roll off the lows', 'make it sound small', 'like an old radio'], ['high pass', 'high pass filter']],
  chorus: [['add chorus', 'chorus', 'make it shimmer', 'thicken it up with chorus', 'some chorus on it', 'put a chorus pedal on it', 'make it sound doubled and shimmery'], ['chorus']],
  tremolo: [['add tremolo', 'tremolo', 'make the volume wobble', 'make it pulse', 'a wobbly tremolo', 'make it flutter in volume', 'pulsing volume', 'make it throb'], ['tremolo']],
  vibrato: [['add vibrato', 'vibrato', 'make the pitch wobble', 'make it warble', 'wobble the pitch', 'some pitch wobble', 'make it quiver', 'like an opera singer'], ['vibrato', 'pitch wobble']],
  bitcrush: [['bitcrush it', 'bit crusher', 'make it lo-fi', 'make it eight bit', 'crush it', 'make it sound like an old video game', 'make it crunchy and digital', 'reduce the bit depth', 'make it low res', 'like a game boy'], ['bit crushing', 'bitcrush']],
  robot: [['make it sound like a robot', 'robot voice', 'ring modulate it', 'ring mod', 'make it robotic', 'make it metallic', 'like a dalek', 'turn me into a robot'], ['ring mod', 'robot effect']],
  stutter: [['make it stutter', 'stutter', 'stutter the start', 'glitch it', 'make it glitchy', 'repeat the first bit over and over', 'a stutter effect', 'like a skipping cd'], ['stutter', 'stuttering']],
  tape_stop: [['tape stop', 'make it slow down and die like a tape stopping', 'wind it down like a record stopping', 'pull the plug on it', 'make it droop at the end', 'like a turntable powering off', 'make it slow to a stop'], ['tape stop']],
};
const AMOUNT = {
  a_little: ['a little {n}', 'a touch of {n}', 'just a bit of {n}', 'a tiny bit of {n}', 'slightly less {n}', 'subtle {n}', 'just a hint of {n}', 'less {n}', 'ease off the {n}', 'only a little {n}', 'turn the {n} down', 'add a little {n}', 'not so much {n}'],
  a_lot: ['a lot of {n}', 'tons of {n}', 'loads of {n}', 'heavy {n}', 'way more {n}', 'extreme {n}', 'massive {n}', 'more {n}', 'drown it in {n}', 'turn the {n} way up', 'max out the {n}', 'add a lot of {n}', 'lots and lots of {n}', '{n}, loads of it', 'really heavy {n}'],
  medium: ['a medium amount of {n}', 'a normal amount of {n}', 'some {n}', 'a bit of {n} but not too much'],
};
function effect() {
  const e = any(Object.keys(FX)), [phrases, nouns] = FX[e];
  if (nouns.length && rnd() < 0.4) { // with a strength
    const amount = any(['a_little', 'a_lot', 'a_lot', 'a_little', 'medium']), f = any(AMOUNT[amount]), n = any(nouns);
    return { key: f + n, said: f.replace('{n}', n), calls: [call('add_effect', amount === 'medium' && rnd() < 0.5 ? { effect: e } : { effect: e, amount })] };
  }
  const p = any(phrases);
  return { key: p, said: p, calls: [call('add_effect', { effect: e })] };
}

// ---------- taking things away ----------
const REMOVE_FRAMES = ['no more {n}', 'take the {n} off', 'lose the {n}', 'remove the {n}', 'without the {n}', 'kill the {n}', 'turn off the {n}', 'drop the {n}', 'get rid of the {n}', 'stop the {n}', "that's enough {n}", 'take away the {n}', 'cut the {n}', 'no {n}'];
const REMOVE = {
  reverse: ['forwards again', 'play it forwards', 'the right way round again', 'stop playing it backwards', 'not backwards anymore'],
  chop: ['stop chopping', 'no more chopping', "don't chop it up anymore", 'leave it in one piece', 'stop slicing it up', 'put it back together'],
  chord: ['no more chord', 'lose the chord', 'just the one note, not a chord', 'stop making it a chord', 'drop the chord'],
  melody: ['stop the melody', 'no more arpeggio', 'lose the arpeggio', 'stop turning it into a tune', 'no melody'],
  beat: ['stop the beat', 'no more drums', 'lose the beat', 'no more beat', 'stop the drum loop'],
  pitch: ['back to normal pitch', 'original pitch', 'reset the pitch', 'put the pitch back', 'at the pitch I sang it'],
  speed: ['normal speed', 'original speed', 'back to regular speed', 'reset the speed', 'at the speed I played it'],
  all: ['take all the effects off', 'no effects', 'remove all effects', 'make it dry', 'completely dry', 'clean, no effects', 'strip the effects off', 'lose all the effects', 'turn everything off'],
};
function remove() {
  if (rnd() < 0.55) {
    const e = any(Object.keys(FX).filter((k) => FX[k][1].length)), f = any(REMOVE_FRAMES), n = any(FX[e][1]);
    return { key: f + n, said: f.replace('{n}', n), calls: [call('remove_effect', { effect: e })] };
  }
  const e = any(Object.keys(REMOVE)), p = any(REMOVE[e]);
  return { key: p, said: p, calls: [call('remove_effect', { effect: e })] };
}

// ---------- pitch ----------
const INTERVALS = [['a semitone', 1], ['a half step', 1], ['a whole step', 2], ['a whole tone', 2], ['a minor third', 3], ['a major third', 4], ['a third', 4], ['a fourth', 5], ['a tritone', 6], ['a fifth', 7],
  ['a minor sixth', 8], ['a major sixth', 9], ['a sixth', 9], ['a minor seventh', 10], ['a major seventh', 11], ['a seventh', 10], ['an octave', 12], ['two octaves', 24], ['a perfect fifth', 7], ['a perfect fourth', 5]];
const UP = ['up {i}', '{i} higher', '{i} up', 'pitch it up {i}', 'raise it {i}', 'transpose it up {i}', 'take it up {i}', 'shift it up by {i}', 'move it up {i}', 'make it {i} higher'];
const DOWN = ['down {i}', '{i} lower', '{i} down', 'pitch it down {i}', 'drop it {i}', 'lower it by {i}', 'transpose it down {i}', 'take it down {i}', 'shift it down by {i}', 'drop it down {i}', 'make it {i} lower'];
const VAGUE_PITCH = [['higher', 5], ['make it higher', 5], ['pitch it up', 5], ['lower', -5], ['make it lower', -5], ['pitch it down', -5], ['a bit higher', 2], ['slightly higher', 2], ['a little lower', -2], ['a touch lower', -2],
  ['much higher', 12], ['way higher', 12], ['way lower', -12], ['much deeper', -12], ['like a chipmunk', 12], ['make it squeaky', 12], ['a deep voice', -7], ['like a monster', -12], ['make it deeper', -5], ['really high', 12], ['really low', -12]];
function pitch() {
  if (rnd() < 0.2) { const [p, st] = any(VAGUE_PITCH); return { key: p, said: p, calls: [call('change_pitch', { semitones: st })] }; }
  const up = rnd() < 0.5, f = any(up ? UP : DOWN);
  let name, st;
  if (rnd() < 0.3) { st = 1 + Math.floor(rnd() * 12); name = `${num(st)} ${st === 1 ? any(['semitone', 'half step']) : any(['semitones', 'half steps', 'semitones'])}`; } else [name, st] = any(INTERVALS);
  return { key: f + name.replace(/\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve/, '#'), said: f.replace('{i}', name), calls: [call('change_pitch', { semitones: up ? st : -st })] };
}

// ---------- speed ----------
const SPEED = [['twice as fast', 2], ['double speed', 2], ['double time', 2], ['two times faster', 2], ['half speed', 0.5], ['half time', 0.5], ['half as fast', 0.5], ['twice as slow', 0.5], ['faster', 1.5], ['speed it up', 1.5], ['quicker', 1.5],
  ['make it faster', 1.5], ['slower', 0.67], ['slow it down', 0.67], ['make it slower', 0.67], ['a bit faster', 1.2], ['slightly faster', 1.2], ['a little slower', 0.8], ['a bit slower', 0.8], ['much faster', 2.5], ['way faster', 2.5],
  ['much slower', 0.4], ['really slow', 0.4], ['slow it right down', 0.4], ['three times as fast', 3], ['triple speed', 3], ['four times faster', 4], ['a quarter speed', 0.25], ['one and a half times as fast', 1.5], ['super fast', 3], ['slow motion', 0.4]];
function speed() {
  if (rnd() < 0.15) { const n = any([25, 50, 75, 80, 90, 110, 120, 150, 200, 300]), f = any(['play it at {n} percent speed', '{n} percent speed', 'at {n} percent of the speed', 'set the speed to {n} percent']); return { key: f, said: f.replace('{n}', n), calls: [call('change_speed', { factor: n / 100 })] }; }
  const [p, f] = any(SPEED);
  return { key: p, said: p, calls: [call('change_speed', { factor: f })] };
}

// ---------- chop, chord, melody, beat, length, reset, undo ----------
const CHOP = {
  shuffled: ['chop it up', 'chop it into tiny pieces', 'slice it up and scramble it', 'cut it into little bits and shuffle them', 'granulate it', 'dice it up', 'chop it up and mix up the pieces', 'shred it', 'cut it up randomly', 'make a collage of tiny pieces', 'scramble it', 'chop it to bits', 'mince it'],
  backwards: ['chop it up and play the pieces in reverse order', 'slice it and run the slices back to front', 'cut it into pieces, last piece first', 'chop it and reverse the order of the bits', 'slice it up, pieces in backwards order'],
  sorted_by_pitch: ['chop it up and sort the pieces by pitch', 'slice it and order the bits from low to high', 'cut it up and arrange the pieces lowest to highest', 'sort the pieces by pitch', 'chop it and line the pieces up by pitch'],
  same: ['chop it up but keep the order', 'slice it into pieces in the same order', 'cut it into bits without rearranging', 'chop it up, same order', 'slice it but do not shuffle'],
};
const CHORD = {
  major: ['a major chord', 'a chord', 'a major triad', 'a happy chord'], minor: ['a minor chord', 'a minor triad', 'a sad chord'], major7: ['a major seventh chord', 'a maj seven', 'a major seven chord', 'a jazzy major seventh chord'],
  minor7: ['a minor seventh chord', 'a minor seven chord', 'a min seven chord'], dom7: ['a dominant seventh chord', 'a seventh chord', 'a dominant seven chord', 'a bluesy seventh chord'],
  dim: ['a diminished chord', 'a dim chord', 'a spooky diminished chord'], sus4: ['a sus four chord', 'a suspended chord', 'a sus chord'], power: ['a power chord', 'fifths and octaves', 'a rock power chord'],
};
const CHORD_FRAMES = ['make it {c}', 'turn it into {c}', 'stack it into {c}', 'play it as {c}', '{c}', 'build {c} out of it', 'harmonize it as {c}', 'make {c} out of that', 'give me {c}', 'I want {c}'];
const MELODY = {
  up: ['a rising arpeggio', 'an arpeggio going up', 'an ascending arpeggio', 'a melody that climbs', 'a scale going up', 'an upward run', 'an arpeggio'],
  down: ['a descending arpeggio', 'an arpeggio going down', 'a falling melody', 'a downward run', 'a melody that falls', 'a scale going down'],
  up_and_down: ['an arpeggio up and down', 'a melody that goes up then back down', 'an arpeggio that rises and falls', 'an up and down arpeggio', 'a run up and back down'],
  random: ['a random melody', 'a melody', 'a little tune', 'a tune with random notes', 'random notes', 'a made up tune', 'a wandering melody'],
};
const MELODY_FRAMES = ['turn it into {m}', 'play it as {m}', 'make {m} out of it', '{m}', 'give me {m}', 'make it {m}', 'play {m} with it'];
const BEAT_N = ['make a beat at {n}', 'a beat at {n} bpm', 'a drum loop at {n}', 'turn it into a beat, {n} beats per minute', 'make a rhythm at {n} bpm', '{n} bpm beat', 'a beat, {n} bpm', 'drums at {n} beats per minute', 'make a groove at {n}'];
const BEAT_VAGUE = [['make a beat', 110], ['turn it into a drum loop', 110], ['make a rhythm out of it', 110], ['give me a groove', 110], ['a slow beat', 80], ['a fast beat', 150], ['a really fast beat', 170], ['a hip hop beat', 90],
  ['a house beat', 125], ['a drum and bass beat', 172], ['a slow groove', 80], ['a techno beat', 130], ['make drums out of it', 110], ['turn that into a beat', 110], ['beatbox it', 110]];
const LEN_N = ['keep your answers under {n} seconds', 'answers no longer than {n} seconds', 'limit it to {n} seconds', 'make the answers {n} seconds long at most', '{n} second answers', 'you can play for up to {n} seconds', 'go on for {n} seconds', 'stop after {n} seconds', 'cut it off at {n} seconds'];
const LEN_VAGUE = [['shorter answers', 4], ['keep it short', 3], ['really short answers', 2], ['longer answers', 15], ['you can go on longer', 15], ['play as long as you like', 30], ['keep your answers brief', 3], ['take your time, long answers', 20]];
const RESET = ['go back to normal', 'reset', 'start over', 'start again', 'back to the beginning', 'clear everything', 'back to plain copying', 'just copy me', 'just play it back as it was', 'forget all that', 'reset everything', 'back to how you started', 'wipe the slate clean'];
const UNDO = ['undo', 'undo that', 'go back', 'never mind', 'go back to how it was', 'the way it was before', 'scratch that', 'take that back', 'no, the previous one', 'revert that', 'I liked it better before', 'go back one', 'not that, what you had before'];
const framed = (bank, frames, slot, name, arg) => () => { const v = any(Object.keys(bank)), x = any(bank[v]), f = any(frames); return { key: f + x, said: f.replace(slot, x), calls: [call(name, { [arg]: v })] }; };
const chop = () => { const o = any(['shuffled', 'shuffled', 'shuffled', 'backwards', 'sorted_by_pitch', 'same']), p = any(CHOP[o]); return { key: p, said: p, calls: [call('chop_up', { order: o })] }; };
const chord = framed(CHORD, CHORD_FRAMES, '{c}', 'make_chord', 'quality');
const melody = framed(MELODY, MELODY_FRAMES, '{m}', 'make_melody', 'shape');
function beat() {
  if (rnd() < 0.45) { const [p, bpm] = any(BEAT_VAGUE); return { key: p, said: p, calls: [call('make_beat', { bpm })] }; }
  const n = 60 + 5 * Math.floor(rnd() * 25), f = any(BEAT_N);
  return { key: f, said: f.replace('{n}', n), calls: [call('make_beat', { bpm: n })] };
}
function length() {
  if (rnd() < 0.35) { const [p, s] = any(LEN_VAGUE); return { key: p, said: p, calls: [call('set_answer_length', { seconds: s })] }; }
  const n = any([1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30]), f = any(LEN_N);
  return { key: f, said: f.replace('{n}', num(n)).replace(/\bone seconds\b/, 'one second').replace(/\b1 seconds\b/, '1 second'), calls: [call('set_answer_length', { seconds: n })] };
}
const reset = () => { const p = any(RESET); return { key: p, said: p, calls: [call('reset')] }; };
const undo = () => { const p = any(UNDO); return { key: p, said: p, calls: [call('undo')] }; };

// ---------- not an instruction ----------
const NONE = ['hello', 'hi there', 'hello how are you', 'okay', 'ok', 'yeah', 'yes', 'no', 'hmm', 'um', 'uh huh', 'wow', 'nice', "that's cool", 'that sounds great', 'I love that', "oh that's weird", 'ha ha', 'la la la la', 'la la la',
  'do re mi fa so', 'doo doo doo', 'one two three four', 'one two', 'testing testing', 'test one two', 'check check', 'what a lovely day', 'I love this song', 'is this thing on', 'can you hear me', 'what time is it', 'my name is Sam',
  'the quick brown fox', 'row row row your boat', 'twinkle twinkle little star', 'happy birthday to you', 'oh yeah', 'baby baby', 'hey', 'boom boom', 'na na na na', 'mm hmm', 'thanks', 'thank you', 'sorry', 'wait', 'hang on', 'what', 'pardon',
  "I don't know", 'let me think', 'so anyway', 'good morning', 'how does this work', 'what can you do', 'who are you', 'ba da ba da', 'shh', 'oops', 'alright', 'cool', 'interesting', 'this is fun', "I can't get no satisfaction",
  'all you need is love', 'we will we will rock you', 'yesterday all my troubles seemed so far away', 'somewhere over the rainbow', 'mary had a little lamb', 'that was strange', 'did you hear that', 'what was that', "I'm hungry",
  'see you later', 'good night', 'one moment', 'a b c d e f g', 'five six seven eight', 'ooh', 'ah', 'hey hey hey', 'come on', "let's go", 'yeah yeah yeah', 'is anybody there', 'where was I', 'that reminds me of something',
  "it's raining outside", 'what should we have for dinner', 'I need a coffee', 'this microphone is good', 'the dog is barking', 'somebody is at the door', 'bom bom bom', 'tick tock', 'dum de dum', 'shoo be doo', 'scooby dooby doo',
  'I like that one', 'not bad', 'pretty good', 'that is funny', 'oh no', 'oh dear', 'bless you', 'excuse me', 'are you listening', 'I wonder', 'maybe', 'sure', 'right', 'so', 'well', 'anyway', 'look at that', 'what a noise'];
// Talk that mentions sound without asking for anything: the hard cases.
const NEAR = ['I used to play the piano', 'that echo was nice', 'my voice sounds high today', 'the reverb in this room is lovely', 'I like the beat', 'that was faster than I expected', 'it sounds backwards to me',
  'was that a chord', 'I think that was lower', 'what a strange melody', 'the last one was the loudest', 'I can hear an echo', 'that sounded like a robot', 'is that distortion or my speakers', 'everything sounds good',
  'the pitch was a bit off there', 'I sang that too high', 'I am going to clap now', 'listen to this', 'here comes a low note', 'this one is going to be loud', 'that was my highest note', 'I love a minor chord',
  'my guitar is out of tune', 'drums are my favourite', 'the tempo felt slow', 'that note was flat', 'I play the bass', 'you sound like a choir', 'that is a nice tune', 'I heard that before', 'it chopped my word in half',
  'you cut me off', 'that was shorter than I thought', 'too long', 'ooh spooky', 'that sounds underwater', 'sounds like a cathedral in here', 'what key is this in', 'is that a fifth', 'how many sounds do you have'];
const SYL = ['la', 'da', 'doo', 'ba', 'na', 'dum', 'bop', 'sha', 'do', 'ooh', 'ah', 'hey', 'yeah', 'mm', 'ta', 'ka', 'boom', 'tss', 'bap', 'wah'];
const WHO = ['my sister', 'the cat', 'my neighbour', 'the weather', 'this room', 'my phone', 'the bus', 'that film', 'my coffee', 'the garden', 'our teacher', 'the kitchen', 'my bike', 'the internet', 'this chair'];
const DOES = ['is late again', 'is really nice today', 'never works properly', 'is my favourite', 'was better yesterday', 'is making a funny noise', 'needs fixing', 'is over there', 'is so quiet', 'came back this morning', 'is too cold', 'looks different'];
function none() {
  const r = rnd();
  let p, key;
  if (r < 0.3) p = any(NONE);
  else if (r < 0.5) p = any(NEAR);
  else if (r < 0.7) { const a = any(SYL), b = any(SYL); p = Array.from({ length: 2 + Math.floor(rnd() * 6) }, (_, i) => (rnd() < 0.7 ? a : b)).join(' '); key = 'syllables' + a; }
  else if (r < 0.8) { const from = 1 + Math.floor(rnd() * 5); p = Array.from({ length: 2 + Math.floor(rnd() * 5) }, (_, i) => WORDS[from + i]).join(' '); key = 'counting'; }
  else if (r < 0.9) { p = any(NONE) + ' ' + any(NONE); key = 'pair'; }
  else { const w = any(WHO); p = w + ' ' + any(DOES); key = 'chat' + w; }
  return { key: key || p, said: p, calls: [] };
}

// ---------- putting sentences together ----------
const SINGLE = [[which, 12], [effect, 22], [remove, 9], [pitch, 12], [speed, 8], [chop, 6], [chord, 7], [melody, 6], [beat, 6], [length, 4], [reset, 3], [undo, 3]];
const weighted = (table) => { let r = rnd() * table.reduce((s, [, w]) => s + w, 0); for (const [f, w] of table) if ((r -= w) < 0) return f; return table[0][0]; };
const COMBINABLE = [[which, 14], [effect, 30], [pitch, 12], [speed, 8], [chop, 6], [chord, 6], [melody, 5], [beat, 5], [remove, 5], [length, 2]];
const JOIN = [' and ', ', ', ' then ', ' and also ', ', and ', ' with ', ' plus '];
function combo() {
  const parts = [], want = rnd() < 0.75 ? 2 : 3;
  for (let tries = 0; parts.length < want && tries < 30; tries++) {
    const p = weighted(COMBINABLE)(), n = p.calls[0].name, shapes = ['make_chord', 'make_melody', 'make_beat'];
    const clash = parts.some((q) => { const m = q.calls[0].name; return (m === n && (n !== 'add_effect' || q.calls[0].args.effect === p.calls[0].args.effect)) || (shapes.includes(m) && shapes.includes(n)); });
    if (!clash) parts.push(p);
  }
  let said = parts[0].said;
  for (const p of parts.slice(1)) said += (any(JOIN) === ' with ' && p.calls[0].name === 'add_effect' && !/^(make|play|put|add|like|turn|run|flip|pull|wind|crank)/.test(p.said) ? ' with ' : any(JOIN.filter((j) => j !== ' with '))) + p.said;
  return { key: parts.map((p) => p.key), said, calls: parts.flatMap((p) => p.calls) };
}

const VERB = /^(play|use|make|put|add|give|turn|chop|slice|cut|take|lose|remove|go|pitch|raise|drop|lower|transpose|shift|move|speed|slow|keep|limit|stack|build|distort|reverse|flip|run|bitcrush|crush|ring|wash|fuzz|crank|roll|dull|filter|thicken|glitch|repeat|wind|pull|kill|stop|get|strip|reset|start|clear|forget|undo|scratch|revert|switch|harmonize|granulate|dice|shred|scramble|sort|pick|answer|overdrive|low pass it|high pass it|mince|beatbox|set|leave|wipe|max|ease)\b/;
const ASK = ['can you ', 'could you ', 'please ', "let's ", 'I want you to ', 'try to ', 'go ahead and ', 'I need you to '];
const LEAD = ['okay ', 'now ', 'actually ', 'no, ', 'wait, ', 'and ', 'so ', 'um ', 'alright ', 'hey ', 'right, ', 'ok now '];
const TAIL = [' please', ' for me', ' this time', ' from now on', ' now', ' okay', ' if you can'];
const MISHEAR = [[/\breverb\b/, ['re verb', 'rever', 'reverb']], [/\bbitcrush\b/, ['bit crush']], [/\blo-fi\b/, ['lo fi', 'low fi']], [/\blow pass\b/, ['lowpass', 'low-pass']], [/\bhigh pass\b/, ['highpass', 'high-pass']],
  [/\bbpm\b/, ['b p m', 'BPM']], [/\bsemitones\b/, ['semi tones']], [/\barpeggio\b/, ['arpegio', 'arpeggio']], [/\btremolo\b/, ['tremelo']], [/\bsus four\b/, ['sus 4', 'sus4']], [/\bseventh\b/, ['7th']], [/\bfifth\b/, ['5th']],
  [/\bthird\b/, ['3rd']], [/\bfourth\b/, ['4th']], [/\bmaj seven\b/, ['maj7', 'major 7']], [/\bmin seven\b/, ['min7', 'minor 7']]];
// The way a speech recogniser would hand it over.
function spoken(said, isCall) {
  if (isCall && VERB.test(said) && rnd() < 0.3) said = any(ASK) + said;
  if (isCall && rnd() < 0.2) said = any(LEAD) + said;
  if (isCall && rnd() < 0.15) said += any(TAIL);
  for (const [re, alts] of MISHEAR) if (re.test(said) && rnd() < 0.3) said = said.replace(re, any(alts));
  const r = rnd();
  if (r < 0.6) said = said.toLowerCase().replace(/[,.]/g, '');
  else if (r < 0.85) said = said[0].toUpperCase() + said.slice(1);
  else said = said[0].toUpperCase() + said.slice(1) + '.';
  return said.replace(/\s+/g, ' ').trim();
}

// A phrasing is kept out of training (for "eval") if its key hashes to 0 mod 10.
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
const heldOut = (key) => (Array.isArray(key) ? key : [key]).some((k) => hash(k) % 10 === 0);

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
const taken = new Set(HANDWRITTEN.map(([said]) => norm(said))), rows = [];
for (let tries = 0; rows.length < SIZE && tries < SIZE * 20; tries++) {
  const r = rnd(), ex = r < 0.16 ? none() : r < 0.42 ? combo() : weighted(SINGLE)();
  const said = spoken(ex.said, ex.calls.length > 0);
  if (taken.has(norm(said))) continue; // each sentence once, and never one of the hand-written tests
  taken.add(norm(said));
  rows.push({ split: heldOut(ex.key) ? 'eval' : 'train', said, calls: ex.calls });
}
for (const [said, calls] of HANDWRITTEN) rows.push({ split: 'test', said, calls });

const here = new URL('.', import.meta.url);
fs.writeFileSync(new URL('data.jsonl', here), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
fs.writeFileSync(new URL('tools.json', here), JSON.stringify(TOOLS, null, 1) + '\n');
const count = (f) => rows.filter(f).length;
console.log(`${rows.length} rows: ${count((r) => r.split === 'train')} train, ${count((r) => r.split === 'eval')} eval, ${count((r) => r.split === 'test')} test`);
console.log(`${count((r) => !r.calls.length)} with no call, ${count((r) => r.calls.length === 1)} with one, ${count((r) => r.calls.length > 1)} with several`);
const per = {};
for (const r of rows) for (const c of r.calls) per[c.name] = (per[c.name] || 0) + 1;
console.log(per);
