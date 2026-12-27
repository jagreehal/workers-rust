import { test as base, expect, type Page } from "@playwright/test";

class DemoPage {
  constructor(private readonly page: Page) {}

  async goto() {
    await this.page.goto("/");
  }

  async greet(name: string) {
    await this.page.getByRole("textbox", { name: "Name" }).fill(name);
    await this.page.getByRole("button", { name: "Send" }).click();
  }

  get answer() {
    return this.page.getByRole("status");
  }

  /** Sends a request to the Rust app inside the page, and returns the status of the response. */
  request(path: string) {
    return this.page.evaluate(async (path) => {
      const { handle } = await import(new URL("/app.mjs", location.href).href);
      const response: Response = await handle(new Request(path));
      return response.status;
    }, path);
  }
}

type Fixtures = {
  demoPage: DemoPage;
  /** Page errors a test expects. Any other fails it. */
  allowedErrors: RegExp[];
  failOnPageErrors: void;
};

export const test = base.extend<Fixtures>({
  demoPage: async ({ page }, use) => use(new DemoPage(page)),
  allowedErrors: [[], { option: true }],
  failOnPageErrors: [
    async ({ page, allowedErrors }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await use();
      expect(errors.filter((error) => !allowedErrors.some((allowed) => allowed.test(error)))).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
