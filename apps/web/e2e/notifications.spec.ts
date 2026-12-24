import { test, expect, FAKE_VAULTS } from "./fixtures";

const PAUSED_EVENT_FIXTURE = {
  vaultId: "meridian-usdc",
  events: [
    {
      id: "evt-paused-1001-0",
      type: "paused",
      ledger: 1001,
      txHash:
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      timestamp: "2026-12-16T12:00:00.000Z",
      payload: { paused: true },
    },
  ],
  nextCursor: null,
};

const SECOND_EVENT_FIXTURE = {
  vaultId: "meridian-usdc",
  events: [
    ...PAUSED_EVENT_FIXTURE.events,
    {
      id: "evt-paused-1002-0",
      type: "paused",
      ledger: 1002,
      txHash:
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      timestamp: "2026-12-16T12:05:00.000Z",
      payload: { paused: false },
    },
  ],
  nextCursor: null,
};

// Pending upstream notification centre dependencies (#1571, #1628, #1630,
// #1632, #1633, #1634, #1635). Remove `test.fixme` once those PRs land on main.
test.describe("Notification Centre E2E (#1636)", () => {
  test.fixme(
    true,
    "Blocked on notification centre implementation (#1571, #1628, #1630, #1632, #1633, #1634, #1635)"
  );

  test.beforeEach(async ({ page, mockWallet }) => {
    await mockWallet();
    await page.route("**/api/v1/vaults", async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("view") === "events") {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(FAKE_VAULTS),
      });
    });
  });

  test("paused event produces an unread critical badge and red bell; popover is not clipped and Mark all as read clears the badge", async ({
    page,
  }) => {
    await page.route("**/api/v1/vaults?view=events*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(PAUSED_EVENT_FIXTURE),
      });
    });

    await page.goto("./");

    const bell = page.getByRole("button", { name: /notifications/i });
    await expect(bell).toBeVisible();
    await expect(bell).toHaveAttribute("data-severity", "critical");

    const badge = bell.getByTestId("notification-unread-badge");
    await expect(badge).toHaveText("1");

    await bell.click();
    const popover = page.getByRole("dialog", { name: /notifications/i });
    await expect(popover).toBeVisible();

    // Ensure the popover is not clipped by the header container.
    const headerBox = await page.locator("header").boundingBox();
    const popoverBox = await popover.boundingBox();
    expect(headerBox).not.toBeNull();
    expect(popoverBox).not.toBeNull();
    expect(popoverBox!.height).toBeGreaterThan(40);
    expect(popoverBox!.y + popoverBox!.height).toBeGreaterThan(
      headerBox!.y + headerBox!.height
    );

    await popover.getByRole("button", { name: /mark all as read/i }).click();
    await expect(badge).toHaveCount(0);
  });

  test("View all opens /app/notifications and lists the received item", async ({
    page,
  }) => {
    await page.route("**/api/v1/vaults?view=events*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(PAUSED_EVENT_FIXTURE),
      });
    });

    await page.goto("./");
    await page.getByRole("button", { name: /notifications/i }).click();
    await page.getByRole("link", { name: /view all/i }).click();

    await expect(page).toHaveURL(/\/notifications$/);
    await expect(page.getByText(/paused/i).first()).toBeVisible();
  });

  test("muting a kind stops it from raising the unread badge", async ({
    page,
  }) => {
    // The notification poll runs every 60 seconds, so the test needs more
    // time than the default 30 second limit.
    test.setTimeout(90_000);
    let callCount = 0;
    await page.route("**/api/v1/vaults?view=events*", async (route) => {
      callCount += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          callCount === 1 ? PAUSED_EVENT_FIXTURE : SECOND_EVENT_FIXTURE
        ),
      });
    });

    await page.goto("./notifications");
    const mutePaused = page.getByRole("switch", { name: /paused/i });
    await expect(mutePaused).toBeVisible();
    await mutePaused.click();

    // Wait for the next events response so the muted kind has been
    // classified before the badge is checked.
    await page.waitForResponse("**/api/v1/vaults?view=events*", {
      timeout: 75_000,
    });
    const bell = page.getByRole("button", { name: /notifications/i });
    await expect(bell.getByTestId("notification-unread-badge")).toHaveCount(0);
  });

  test("a second poll with the same event adds no duplicate", async ({
    page,
  }) => {
    // The notification poll runs every 60 seconds, so the test needs more
    // time than the default 30 second limit.
    test.setTimeout(90_000);
    await page.route("**/api/v1/vaults?view=events*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(PAUSED_EVENT_FIXTURE),
      });
    });

    await page.goto("./notifications");
    await expect(page.getByTestId("notification-item")).toHaveCount(1);

    // Wait for the next events response from the poll, which sends the same
    // fixture again.
    await page.waitForResponse("**/api/v1/vaults?view=events*", {
      timeout: 75_000,
    });
    await expect(page.getByTestId("notification-item")).toHaveCount(1);
  });

  test("a 404 from the events view leaves the bell with no badge and shows no error toast", async ({
    page,
  }) => {
    await page.route("**/api/v1/vaults?view=events*", async (route) => {
      await route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ error: "Events view unavailable" }),
      });
    });

    await page.goto("./");
    const bell = page.getByRole("button", { name: /notifications/i });
    await expect(bell).toBeVisible();
    await expect(bell.getByTestId("notification-unread-badge")).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
});
