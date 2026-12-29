import { useTranslation } from "react-i18next";

/**
 * In-app 404 page (issue #793).
 *
 * Rendered by `App` for any route the SPA does not recognise, so an unmatched
 * path shows a product-styled page instead of Vercel's default 404. Matches the
 * dashboard/status pages' design language (`bg-night`, blue accent, bordered
 * fallback action).
 */
export function NotFound() {
  const { t } = useTranslation();

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="relative flex min-h-[100dvh] items-center justify-center overflow-hidden bg-night px-safe pb-safe pt-4 text-paper outline-none sm:px-6"
    >
      <div className="relative z-10 w-full max-w-md text-center">
        <p className="text-sm font-semibold uppercase tracking-widest text-gray-400">
          404
        </p>
        <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-paper">
          {t("notFound.title")}
        </h1>
        <p className="mt-3 text-sm text-gray-400">
          {t("notFound.description")}
        </p>
        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <a
            href="/app/"
            className="w-full rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-entry sm:w-auto focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:outline-none"
          >
            {t("notFound.backToDashboard")}
          </a>
          <a
            href="/"
            className="w-full rounded-lg border border-gray-700 px-4 py-2 text-sm font-medium text-gray-300 transition-colors duration-150 hover:border-gray-600 hover:text-paper sm:w-auto focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none"
          >
            {t("notFound.home")}
          </a>
        </div>
      </div>
    </main>
  );
}
