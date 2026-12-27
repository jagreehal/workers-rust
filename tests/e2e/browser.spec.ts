import { expect, test } from "./fixtures";

test("the Rust app answers inside the page", async ({ demoPage }) => {
  await demoPage.goto();
  await demoPage.greet("Ferris & co");
  await expect(demoPage.answer).toHaveText("Hello, Ferris & co!");
});

test.describe("after a panic", () => {
  test.use({ allowedErrors: [[/on purpose/, /unreachable/], { option: true }] });

  test("the page keeps working", async ({ demoPage }) => {
    await demoPage.goto();
    expect(await demoPage.request("/panic")).toBe(500);
    await demoPage.greet("Ferris");
    await expect(demoPage.answer).toHaveText("Hello, Ferris!");
  });
});
