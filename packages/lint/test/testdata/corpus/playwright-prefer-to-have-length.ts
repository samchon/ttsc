declare const test: any;
declare const expect: any;
declare const page: any;
import { test, expect } from "@playwright/test";

test("checks length", async ({ page }) => {
  const texts = await page.locator("li").allTextContents();
  // expect: playwright/prefer-to-have-length error
  expect(texts.length).toBe(2);
});
