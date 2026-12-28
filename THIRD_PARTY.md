# Third-party parts

The MIT licence in `LICENSE` covers KitKat's own code. These parts have their own terms.

| Part | Used for | Where it lives | Licence |
| --- | --- | --- | --- |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) | Runs the models | jsDelivr / unpkg | MIT |
| [lamejs](https://www.npmjs.com/package/@breezystack/lamejs) | MP3 files | `vendor/` | LGPL-3.0 |
| [Archivo](https://github.com/Omnibus-Type/Archivo) | Typeface | `fonts/` | SIL OFL 1.1 |
| [Spleeter](https://github.com/deezer/spleeter) by Deezer, [ONNX conversion](https://huggingface.co/Best-Practice/spleeter-4stems-onnx) | Fast | Hugging Face | Weights MIT per Deezer's JOSS paper, conversion Apache-2.0 |
| [HTDemucs](https://github.com/facebookresearch/demucs) by Meta, [ONNX conversion](https://huggingface.co/Ryan5453/unblend) | Best, Six layers | Hugging Face | Code MIT. **No licence is stated for the weights** |

The HTDemucs weights are not stored in this repository; each visitor's browser downloads
them from Hugging Face. Meta's MIT licence covers the Demucs code and does not mention the
weights, some of whose training data (MUSDB18-HQ) is for non-commercial use. For a
commercial product, get advice first or offer Fast only: delete `best` and `six` from
`MODES` in `config.js`.

The audio preparation for HTDemucs in `engine.js` was written with reference to
[unblend](https://github.com/Ryan5453/unblend) (MIT, Ryan Fahey), and for Spleeter to the
notes on its ONNX conversion page.

The key profiles in `analyze.js` are the "bgate" set from Faraldo, Jordà and Herrera (2017).
