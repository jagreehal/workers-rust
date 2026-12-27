// A Lambda handler with a bug that has nothing to do with a Rust panic.
import "./dist/lambda.mjs";

export const handler = () =>
  new Promise(() => {
    setTimeout(() => {
      throw new Error("an ordinary bug");
    });
  });
