# U2Netp browser model asset

This folder contains the lightweight, general salient-object model used for MOA studio's local browser background-removal prototype. It is not a portrait-only model and does not guarantee production-quality edges.

- Original authors: Xuebin Qin, Zichen Zhang, Chenyang Huang, Masood Dehghan, Osmar R. Zaiane, Martin Jagersand.
- Original project: https://github.com/xuebinqin/U-2-Net
- Original paper: U2-Net: Going Deeper with Nested U-Structure for Salient Object Detection (Pattern Recognition, 2020).
- Upstream repository license: Apache License 2.0; the unmodified upstream text is included in `U2NET-LICENSE.txt`.
- Converted ONNX distributor: Daniel Gatis / rembg, not the original authors' own ONNX release.
- ONNX source: https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx
- Distributor implementation and reference checksum: https://github.com/danielgatis/rembg/blob/main/rembg/sessions/u2netp.py
- Expected MD5 from the distributor: `8e83ca70e441ab06c318d82300c84806`.
- Local changes to the ONNX asset: none; the downloaded bytes are preserved and checksum-verified. No model conversion, retraining, or quantization was performed here.

The original repository distributes `u2netp.pth` and has Apache-2.0 at repository level; its README does not contain a separate model-weight-specific grant. The rembg MIT license must not be treated as replacing upstream model terms. Preserve this attribution and the upstream license when distributing this asset.

Processing reference: RGB resized to 320x320, scaled by the image's maximum channel value, normalized by ImageNet mean/std, float32 NCHW. Use the first model output, min-max normalize with a zero-range guard, and resize the mask to the original image size. Do not add a second sigmoid. The inference implementation is separate from asset preparation.

The model is served as a static file and inference is intended to run on the user's device. This does not require a paid inference API or transmission of the selected photo to a model server. Actual privacy, quality, performance, and offline behavior must be tested in the application.
