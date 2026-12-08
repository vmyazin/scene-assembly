// The runtime is installed only inside the image (see package.json here), so the
// repository's own typecheck has no types for it. server.ts narrows it to the
// `OrtRuntime` slice it uses.
declare module 'onnxruntime-node';
