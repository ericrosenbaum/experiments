"""Fine-tune FunctionGemma on the speakerphone's functions.

Follows the settings of Google's FunctionGemma fine-tuning recipe (the Mobile
Actions notebook in the gemma-cookbook): full fine-tune, loss on the answer
only, two epochs at a low learning rate. Reads data.jsonl and tools.json from this folder, which
make-dataset.mjs writes.

  python finetune.py --out speakerphone-functiongemma
  python finetune.py --out smoke --limit 32 --eval 8 --epochs 1   # quick check that it runs

It scores the model before and after on phrasings it never trains on (the
"eval" split) and on the hand-written instructions (the "test" split). A row
counts only if every call and every argument is exactly as expected, before
any of the repairs the page makes.
"""
import argparse, json, re, random
from pathlib import Path

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer, Trainer, TrainingArguments

HERE = Path(__file__).parent
# The page sends exactly this developer line (local.js), so training must too.
DEVELOPER = "You are a model that can do function calling with the following functions"

p = argparse.ArgumentParser()
p.add_argument("--base", default="google/functiongemma-270m-it")
p.add_argument("--out", default="speakerphone-functiongemma")
p.add_argument("--epochs", type=float, default=2)
p.add_argument("--lr", type=float, default=1e-5)
p.add_argument("--batch", type=int, default=4)
p.add_argument("--accumulate", type=int, default=8)
p.add_argument("--limit", type=int, default=0, help="train on only this many rows (for a quick check)")
p.add_argument("--eval", type=int, default=300, help="how many held-out rows to score, as well as the whole test split")
p.add_argument("--test", type=int, default=0, help="score only this many of the test rows (for a quick check)")
p.add_argument("--skip-baseline", action="store_true", help="do not score the model before training")
p.add_argument("--push", default="", help="Hugging Face repository to upload the result to, e.g. you/speakerphone-functiongemma")
args = p.parse_args()

tools = json.loads((HERE / "tools.json").read_text())
rows = [json.loads(l) for l in (HERE / "data.jsonl").read_text().splitlines() if l.strip()]
split = lambda name: [r for r in rows if r["split"] == name]
train, held, test = split("train"), split("eval"), split("test")
random.Random(1).shuffle(train)
random.Random(1).shuffle(held)
if args.limit: train = train[: args.limit]
held = held[: args.eval]
if args.test: test = test[: args.test]

tok = AutoTokenizer.from_pretrained(args.base)
cuda = torch.cuda.is_available()
bf16 = cuda and torch.cuda.is_bf16_supported()
model = AutoModelForCausalLM.from_pretrained(args.base, dtype=torch.bfloat16 if bf16 else torch.float32, attn_implementation="eager")
if cuda: model.to("cuda")


def messages(row, answer=True):
    m = [{"role": "developer", "content": DEVELOPER}, {"role": "user", "content": row["said"]}]
    if not answer: return m
    if row["calls"]:
        m.append({"role": "assistant", "tool_calls": [{"type": "function", "function": {"name": c["name"], "arguments": c["args"]}} for c in row["calls"]]})
    else:
        # Talk that is not an instruction: the page reads no call as "carry on as before".
        m.append({"role": "assistant", "content": "none"})
    return m


def pair(row):
    prompt = tok.apply_chat_template(messages(row, False), tools=tools, tokenize=False, add_generation_prompt=True)
    full = tok.apply_chat_template(messages(row), tools=tools, tokenize=False)
    assert full.startswith(prompt), "the chat template did not put the answer after the prompt"
    return {"prompt": prompt, "completion": full[len(prompt):]}


def number(v):
    v = v.strip()
    return float(v) if re.fullmatch(r"-?\d*\.?\d+", v) else v.strip("\"'")


def parse(text):
    """The same reading of the model's answer as parseCalls in local.js."""
    calls = []
    for name, body in re.findall(r"call:(\w+)\{([^}]*)\}", text):
        a = {}
        for k, esc, bare in re.findall(r"(\w+):(?:<escape>(.*?)<escape>|([^,}]+))", body):
            a[k] = number(esc if esc else bare)
        calls.append((name, tuple(sorted(a.items()))))
    return calls


def wanted(row):
    return [(c["name"], tuple(sorted((k, float(v) if isinstance(v, (int, float)) else v) for k, v in c["args"].items()))) for c in row["calls"]]


@torch.no_grad()
def score(rows, label, show=0):
    model.eval()
    right, misses = 0, []
    for r in rows:
        ids = tok.apply_chat_template(messages(r, False), tools=tools, add_generation_prompt=True, return_tensors="pt", return_dict=True).to(model.device)
        out = model.generate(**ids, max_new_tokens=96, do_sample=False, pad_token_id=tok.pad_token_id)
        text = tok.decode(out[0][ids["input_ids"].shape[1]:], skip_special_tokens=False)
        if parse(text) == wanted(r): right += 1
        else: misses.append((r["said"], text.replace("<end_of_turn>", "").replace("<pad>", "").strip()[:160]))
    print(f"{label}: {right} of {len(rows)} exactly right")
    for said, got in misses[:show]: print(f"   {said!r} -> {got}")
    return right


def encode(row):
    # Tokenised here rather than left to a trainer, so the prompt is exactly the
    # one the page builds (one <bos>, nothing appended) and only the answer is learned.
    t = pair(row)
    a = tok(t["prompt"], add_special_tokens=False)["input_ids"]
    b = tok(t["completion"], add_special_tokens=False)["input_ids"]
    return {"input_ids": a + b, "labels": [-100] * len(a) + b}


def collate(batch):
    n = max(len(x["input_ids"]) for x in batch)
    return {
        "input_ids": torch.tensor([x["input_ids"] + [tok.pad_token_id] * (n - len(x["input_ids"])) for x in batch]),
        "attention_mask": torch.tensor([[1] * len(x["input_ids"]) + [0] * (n - len(x["input_ids"])) for x in batch]),
        "labels": torch.tensor([x["labels"] + [-100] * (n - len(x["labels"])) for x in batch]),
    }


sample = pair(train[0])
print("An example of what it learns from. The prompt ends:\n ...", sample["prompt"][-160:].replace("\n", "\\n"))
print("and the answer to learn is:\n    ", sample["completion"].replace("\n", "\\n"))
longest = max(len(encode(r)["input_ids"]) for r in train[:200])
print(f"{len(train)} training rows, about {longest} tokens each (nearly all of it the function list)")

if not args.skip_baseline:
    score(held, "before training, held-out phrasings")
    score(test, "before training, hand-written test")

trainer = Trainer(
    model=model,
    train_dataset=[encode(r) for r in train],
    data_collator=collate,
    args=TrainingArguments(
        output_dir=args.out,
        num_train_epochs=args.epochs,
        per_device_train_batch_size=args.batch,
        gradient_accumulation_steps=args.accumulate,
        learning_rate=args.lr,
        lr_scheduler_type="cosine",
        warmup_ratio=0.05,
        gradient_checkpointing=cuda,
        optim="adamw_torch_fused" if cuda else "adamw_torch",
        bf16=bf16,
        fp16=cuda and not bf16,
        logging_steps=10,
        save_strategy="no",
        report_to="none",
    ),
)
trainer.train()

score(held, "after training, held-out phrasings", show=40)
score(test, "after training, hand-written test", show=60)

model.float()
trainer.save_model(args.out)
tok.save_pretrained(args.out)
print("saved to", args.out)
if args.push:
    model.push_to_hub(args.push)
    tok.push_to_hub(args.push)
    print("uploaded to", args.push)
