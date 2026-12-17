# Fine-tuning the on-device model

The speakerphone's small model picks from twelve functions (`../tools.js`).
Off the shelf it gets many instructions wrong. FunctionGemma 270M is meant to
be fine-tuned on the functions it will call, and this folder is everything
for doing that.

| File | What it is |
|---|---|
| `make-dataset.mjs` | writes the training data: thousands of made-up spoken instructions with the calls they should produce |
| `handwritten.mjs` | 58 instructions written by hand, never trained on: the test |
| `data.jsonl`, `tools.json` | what the generator wrote (one `{ split, said, calls }` per line; the function declarations) |
| `finetune.py` | trains, and scores the model before and after |
| `to-onnx.py` | turns the result into the files the page loads |
| `finetune.ipynb` | the same steps as a notebook for Colab |

## Doing a run

You need a GPU (a free Colab T4 will do), a Hugging Face account, the licence
accepted on the `google/functiongemma-270m-it` page, and an access token that
can write.

Open `finetune.ipynb` in Colab, set your Hugging Face name in the first cell
and run the cells in order. Or, on any machine with a GPU:

```
pip install "transformers==4.57.1" accelerate "optimum-onnx[onnxruntime]" onnxconverter-common
hf auth login
python finetune.py --out speakerphone-functiongemma
python to-onnx.py speakerphone-functiongemma speakerphone-functiongemma-ONNX --push YOU/speakerphone-functiongemma-ONNX
```

Then on the page: Settings, "Your fine-tuned FunctionGemma", and paste
`YOU/speakerphone-functiongemma-ONNX`. The repository has to be public, since
the page fetches it without a login.

## The data

`node make-dataset.mjs` regenerates it (the same every time; it is seeded).
Each row is built from phrase lists for one to three intentions, then dressed
the way a speech recogniser delivers it: sometimes capitalised with a full
stop, sometimes with "can you" in front or "please" behind, sometimes with a
word misheard. About a tenth of the rows are not instructions at all
(chatter, counting, singing syllables, remarks about the sound), and for
those the model learns to answer "none".

The split is by phrasing, not by row: a tenth of the phrasings are held out
whole as `eval`, so the score there is on wordings it never saw. `test` is
the hand-written list.

If you change `../tools.js`, regenerate, retrain, and check that the page
and the data still agree: the model is trained on exactly the prompt the page
sends (the developer line in `local.js` plus the declarations in `tools.js`).

The best way to improve it is to add what you actually say. Put the
instructions it gets wrong into `handwritten.mjs` (to measure) and phrasings
like them into the lists in `make-dataset.mjs` (to teach), but not the same
sentences in both.

## What has and has not been tried

Tried, on a CPU, with an ungated copy of the base model:

- `finetune.py` end to end on 40 rows: training, scoring, saving. The loss
  fell from 1.1 to 0.5 and the answers were well-formed calls or "none".
- `to-onnx.py` on the result and on the untouched base model, and the files
  it writes run in transformers.js 4.3.2 (the version the page uses) in Node.
  The 32-bit file gave the same answers as PyTorch (19 of the 58 hand-written
  instructions exactly right, as it comes). The 16-bit file got 18 and agreed
  with the 32-bit one on 43 of 58, so 16-bit does shift answers the model is
  not sure of. If a trained model scores well in `finetune.py` and worse on
  the page, try the 32-bit file (`?dtype=fp32` on the page's address).

Not tried: a full run on a GPU, so the settings (two epochs, learning rate
1e-5, batches of 4 accumulated to 32, taken from Google's recipe for this
model) are a starting point and the final score is not known; the upload
steps; and the exported model on WebGPU in a browser.
