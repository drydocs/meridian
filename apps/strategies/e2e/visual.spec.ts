import { test, expect } from "@playwright/test";

test.describe("Strategies App Visual Regression", () => {
  test.beforeEach(async ({ page }) => {
    // Disable animations for consistent screenshots
    await page.addStyleTag({
      content: `
        *, *::before, *::after {
          animation-duration: 0s !important;
          animation-delay: 0s !important;
          transition-duration: 0s !important;
          transition-delay: 0s !important;
        }
      `,
    });
  });

  test.describe("App Shell", () => {
    test("renders correctly on desktop", async ({ page }) => {
      await page.goto("/");
      await expect(page.locator(".shell")).toBeVisible();
      await expect(page).toHaveScreenshot("app-shell-desktop.png");
    });

    test("renders correctly on mobile", async ({ page }) => {
      await page.goto("/");
      await expect(page.locator(".shell")).toBeVisible();
      await expect(page).toHaveScreenshot("app-shell-mobile.png");
    });
  });

  test.describe("Single Run View - Empty State", () => {
    test("renders form correctly on desktop", async ({ page }) => {
      await page.goto("/");
      await expect(page.locator('[data-testid="view-single-run"]')).toBeVisible();
      await expect(page.locator('[data-testid="scenario-form"]')).toBeVisible();
      await expect(page).toHaveScreenshot("single-run-empty-desktop.png");
    });

    test("renders form correctly on mobile", async ({ page }) => {
      await page.goto("/");
      await expect(page.locator('[data-testid="view-single-run"]')).toBeVisible();
      await expect(page.locator('[data-testid="scenario-form"]')).toBeVisible();
      await expect(page).toHaveScreenshot("single-run-empty-mobile.png");
    });
  });

  test.describe("History View - Empty State", () => {
    test("renders empty history correctly on desktop", async ({ page }) => {
      await page.goto("/");
      await page.click('[data-testid="nav-history"]');
      await expect(page.locator('[data-testid="empty-history"]')).toBeVisible();
      await expect(page).toHaveScreenshot("history-empty-desktop.png");
    });

    test("renders empty history correctly on mobile", async ({ page }) => {
      await page.goto("/");
      await page.click('[data-testid="nav-history"]');
      await expect(page.locator('[data-testid="empty-history"]')).toBeVisible();
      await expect(page).toHaveScreenshot("history-empty-mobile.png");
    });
  });

  test.describe("Comparison View - Empty State", () => {
    test("renders empty comparison correctly on desktop", async ({ page }) => {
      await page.goto("/");
      await page.click('[data-testid="nav-comparison"]');
      await expect(page.locator('[data-testid="empty-comparison"]')).toBeVisible();
      await expect(page).toHaveScreenshot("comparison-empty-desktop.png");
    });

    test("renders empty comparison correctly on mobile", async ({ page }) => {
      await page.goto("/");
      await page.click('[data-testid="nav-comparison"]');
      await expect(page.locator('[data-testid="empty-comparison"]')).toBeVisible();
      await expect(page).toHaveScreenshot("comparison-empty-mobile.png");
    });
  });
});
