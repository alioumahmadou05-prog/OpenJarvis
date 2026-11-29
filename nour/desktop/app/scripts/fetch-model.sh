#!/usr/bin/env bash
# Downloads the offline speech model (Whisper base, ONNX q8) into models/ (about 78 MB).
set -euo pipefail
M=models/onnx-community/whisper-base; mkdir -p "$M/onnx"
for f in config.json generation_config.json preprocessor_config.json tokenizer.json tokenizer_config.json added_tokens.json \
         special_tokens_map.json normalizer.json vocab.json merges.txt onnx/encoder_model_quantized.onnx onnx/decoder_model_merged_quantized.onnx; do
  curl -sfL -o "$M/$f" "https://huggingface.co/onnx-community/whisper-base/resolve/main/$f"
done
echo "model ready in $M"
