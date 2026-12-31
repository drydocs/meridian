import { test, expect } from "@playwright/test";

// Each test runs once per viewport project; the project name is appended to the
// baseline file name by snapshotPathTemplate.
test.describe("Strategies App Visual Regression", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".shell")).toBeVisible();
  });

  test("renders the app shell", async ({ page }) => {
    await expect(page).toHaveScreenshot("app-shell.png");
  });

  test("renders the empty single run form", async ({ page }) => {
    await expect(page.locator('[data-testid="view-single-run"]')).toBeVisible();
    await expect(page.locator('[data-testid="scenario-form"]')).toBeVisible();
    await expect(page).toHaveScreenshot("single-run-empty.png", {
      fullPage: true,
    });
  });

  test("renders the empty history view", async ({ page }) => {
    await page.click('[data-testid="nav-history"]');
    await expect(page.locator('[data-testid="empty-history"]')).toBeVisible();
    await expect(page).toHaveScreenshot("history-empty.png");
  });

  test("renders the empty comparison view", async ({ page }) => {
    await page.click('[data-testid="nav-comparison"]');
    await expect(
      page.locator('[data-testid="empty-comparison"]')
    ).toBeVisible();
    await expect(page).toHaveScreenshot("comparison-empty.png");
  });
});
