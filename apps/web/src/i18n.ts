import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import en from "../messages/en.json";
import fr from "../messages/fr.json";

export function getBrowserLanguage() {
  if (typeof window !== "undefined") {
    const param = new URLSearchParams(window.location.search).get("lang");
    if (param === "en" || param === "fr") {
      try {
        localStorage.setItem("language", param);
      } catch {
        // Ignore storage write errors in restricted browsing contexts.
      }
      return param;
    }
  }
  return (
    localStorage.getItem("language") ??
    (navigator.language.startsWith("fr") ? "fr" : "en")
  );
}

export function initialiseI18n() {
  return i18n.use(initReactI18next).init({
    resources: {
      en: { translation: en },
      fr: { translation: fr },
    },
    fallbackLng: "en",
    lng: getBrowserLanguage(),
    interpolation: {
      escapeValue: false,
    },
  });
}

export default i18n;
