"""Turn the fine-tuned model into the files the browser loads.

  python to-onnx.py speakerphone-functiongemma speakerphone-functiongemma-ONNX
  python to-onnx.py speakerphone-functiongemma speakerphone-functiongemma-ONNX --push you/speakerphone-functiongemma-ONNX

Writes the layout transformers.js expects: the tokenizer and config at the top
and the weights in onnx/, in two sizes. The page picks model_fp16 where the
graphics card does 16-bit maths (most do) and model.onnx where it does not.
There is no 4-bit file: the stock 4-bit FunctionGemma did much worse than the
full one when tried, and most of this model is its word table anyway.

  onnx/model.onnx       32-bit, about 1.1 GB
  onnx/model_fp16.onnx  16-bit, about 540 MB

Needs: pip install "optimum-onnx[onnxruntime]" onnxconverter-common
"""
import argparse, json, shutil, subprocess, warnings
from pathlib import Path

import numpy as np
import onnx
from onnx import helper, numpy_helper
from onnxconverter_common import float16

warnings.filterwarnings("ignore", message="the float32 number")  # thousands of these, about tiny values rounding

p = argparse.ArgumentParser()
p.add_argument("model", help="folder finetune.py saved to")
p.add_argument("out")
p.add_argument("--push", default="", help="Hugging Face repository to upload to")
args = p.parse_args()

def share_word_table(model):
    """The model reads words in and writes words out with one table, but the
    export stores it twice, once turned on its side. Keep one copy and turn it
    when the model runs, which halves the download."""
    g = model.graph
    inits = {i.name: i for i in g.initializer}
    head = next(n for n in g.node if n.op_type == "MatMul" and "lm_head" in n.name)
    w = next(i for i in head.input if i in inits)
    W = numpy_helper.to_array(inits[w])
    for n in g.node:
        if n.op_type != "Gather" or n.input[0] not in inits: continue
        E = numpy_helper.to_array(inits[n.input[0]])
        if E.shape == W.shape[::-1] and np.array_equal(E.T, W):
            turned = w + "_shared"
            g.node.insert(list(g.node).index(head), helper.make_node("Transpose", [n.input[0]], [turned], perm=[1, 0], name="/lm_head/Transpose"))
            head.input[list(head.input).index(w)] = turned
            g.initializer.remove(inits[w])
            return
    print("the word table was not stored twice; left as it is")


def to_fp16(model):
    """16-bit weights, with the inputs and outputs left as 32-bit. The converter
    needs two repairs on this model, or the file will not load: the model's own
    casts to 32-bit have to become casts to 16-bit, and the layers that read
    another layer's output must not read it through the 32-bit copy made for
    the outside."""
    own = {n.name for n in model.graph.node if n.op_type == "Cast"}
    half = float16.convert_float_to_float16(model, keep_io_types=True, disable_shape_infer=True)
    outs = {o.name for o in half.graph.output}
    for n in half.graph.node:
        if n.op_type != "Cast": continue
        if n.name in own:
            for a in n.attribute:
                if a.name == "to" and a.i == onnx.TensorProto.FLOAT: a.i = onnx.TensorProto.FLOAT16
        elif n.output[0] in outs:
            for other in half.graph.node:
                for k, name in enumerate(other.input):
                    if name == n.output[0]: other.input[k] = n.input[0]
    return half


out, tmp = Path(args.out), Path(args.out + "-export")
(out / "onnx").mkdir(parents=True, exist_ok=True)
subprocess.run(["optimum-cli", "export", "onnx", "--model", args.model, "--task", "text-generation-with-past", str(tmp)], check=True)
for f in tmp.iterdir():
    if f.suffix != ".onnx" and not f.name.endswith(".onnx_data"): shutil.copy(f, out / f.name)

# transformers.js looks for the chat template inside tokenizer_config.json
template, config = out / "chat_template.jinja", out / "tokenizer_config.json"
if template.exists():
    c = json.loads(config.read_text())
    c.setdefault("chat_template", template.read_text())
    config.write_text(json.dumps(c, indent=1))

model = onnx.load(str(tmp / "model.onnx"))
share_word_table(model)
onnx.save(model, str(out / "onnx" / "model.onnx"))

onnx.save(to_fp16(model), str(out / "onnx" / "model_fp16.onnx"))

shutil.rmtree(tmp)
for f in sorted((out / "onnx").iterdir()): print(f"{f.name}: {f.stat().st_size / 1e6:.0f} MB")

if args.push:
    from huggingface_hub import HfApi
    api = HfApi()
    api.create_repo(args.push, exist_ok=True)
    api.upload_folder(folder_path=str(out), repo_id=args.push)
    print("uploaded to", args.push, "- paste that name into Settings on the page")
