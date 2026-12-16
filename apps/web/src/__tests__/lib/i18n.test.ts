import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { getBrowserLanguage } from "../../i18n";

describe("getBrowserLanguage", () => {
  const originalUrl = window.location.href;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    window.history.replaceState({}, "", originalUrl);
  });

  it("reads ?lang=fr from URL and persists it to localStorage", () => {
    window.history.replaceState({}, "", "/app/?lang=fr");
    expect(getBrowserLanguage()).toBe("fr");
    expect(localStorage.getItem("language")).toBe("fr");
  });

  it("falls back to stored language when no ?lang query parameter is present", () => {
    window.history.replaceState({}, "", "/app/");
    localStorage.setItem("language", "fr");
    expect(getBrowserLanguage()).toBe("fr");
  });
});
