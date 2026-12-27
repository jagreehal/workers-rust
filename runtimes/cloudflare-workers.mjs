// Stands in for the parts of Cloudflare's runtime that the `worker` crate always needs.
export const tracing = {};

let onAbort;
export const aborted = (callback) => (onAbort = callback);
export const abortIsolate = (reason) => onAbort(reason);

globalThis.FixedLengthStream ??= class extends TransformStream {
  constructor() {
    super();
  }
};
