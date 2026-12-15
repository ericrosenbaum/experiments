# Echolaliator

A from-scratch browser prototype of the [Echolaliator](https://www.ericrosenbaum.com/echolaliator):
it listens, cuts what it hears into phrases, tags each one, and when you pause
it answers with something you played or said earlier.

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
