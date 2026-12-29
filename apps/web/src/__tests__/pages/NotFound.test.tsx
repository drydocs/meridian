import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { NotFound } from "../../pages/NotFound";
import en from "../../../messages/en.json";
import fr from "../../../messages/fr.json";

function renderNotFound(lng: "en" | "fr" = "en") {
  const instance = createInstance();
  void instance.init({
    resources: { en: { translation: en }, fr: { translation: fr } },
    lng,
    fallbackLng: "en",
    initAsync: false,
    interpolation: { escapeValue: false },
  });
  return render(
    <I18nextProvider i18n={instance}>
      <NotFound />
    </I18nextProvider>
  );
}

describe("NotFound", () => {
  it("renders a 404 heading and description in English", () => {
    renderNotFound("en");
    expect(screen.getByText("404")).toBeDefined();
    expect(screen.getByText(en.notFound.title)).toBeDefined();
    expect(screen.getByText(en.notFound.description)).toBeDefined();
  });

  it("links back to the dashboard and home", () => {
    renderNotFound("en");

    const dashboard = screen.getByText(en.notFound.backToDashboard);
    expect(dashboard.getAttribute("href")).toBe("/app/");

    const home = screen.getByText(en.notFound.home);
    expect(home.getAttribute("href")).toBe("/");
  });

  it("renders translated copy in French", () => {
    renderNotFound("fr");
    expect(screen.getByText("404")).toBeDefined();
    expect(screen.getByText(fr.notFound.title)).toBeDefined();
    expect(screen.getByText(fr.notFound.description)).toBeDefined();
    expect(screen.getByText(fr.notFound.backToDashboard)).toBeDefined();
    expect(screen.getByText(fr.notFound.home)).toBeDefined();
  });
});
