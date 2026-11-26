// Pinned, same-origin assets. Models are downloaded to the device; photos are never uploaded.
export const BG_ASSETS = Object.freeze({
  modelUrl: '/models/u2netp.onnx',
  modelBytes: 4574861,
  modelSha256: '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8',
  runtimeModule: '/vendor/onnxruntime-web-1.23.2/ort.wasm.min.mjs',
  wasmBase: '/vendor/onnxruntime-web-1.23.2/',
  cacheName: 'moa-bg-u2netp-v1',
  timeoutMs: 180000,
});
