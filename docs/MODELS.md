# Models

**Status: no model has been downloaded or run for this repository yet.** The llama.cpp provider is tested against a local stub server that speaks llama-server's streaming API. Nothing in the README or here reports a speed or quality number, because none has been measured.

## Choosing one

`aegis doctor` reads your RAM and suggests a size. On an Intel Mac without a GPU, keep to small instruct models in GGUF format with Q4 quantization:

| RAM | Size |
|---|---|
| 8 GB | 3B parameters or smaller (about 1–2.5 GB on disk) |
| 16 GB | 3–4B is comfortable; 7B works but is slow on CPU |
| 24 GB or more | up to 7B is practical on CPU |

Candidates named in the design (verify each license yourself before downloading, and record it below):

- Qwen2.5-1.5B-Instruct (listed as Apache-2.0)
- Phi-3.5-mini-instruct (listed as MIT)

Sizes within one model family don't always share a license, so check the exact model card of the size you pick, not the family.

## License record

Fill this in before a model is used. Aegis expects the file in `~/.aegis/models/`, named so that it starts with the `model` value in `config.json` (or the only `.gguf` file there).

| File | Source (model card URL) | License | Checked on | SHA-256 |
|---|---|---|---|---|
| | | | | |

## Model behaviour Aegis assumes

- The model is unreliable at native function calling, so Aegis asks for one JSON object per turn and passes a JSON Schema as llama-server's `response_format`.
- The model may ignore the schema anyway: an invalid reply is retried once, then shown as a plain answer.
- The model may follow instructions planted in files. That is expected, and it is why rules live in the policy engine.
