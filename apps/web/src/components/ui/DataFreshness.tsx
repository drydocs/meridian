import { useTranslation } from "react-i18next";

interface DataFreshnessProps {
  updatedAt?: number | undefined;
  isStale: boolean;
  className?: string;
}

/** Marks cached data as stale and shows when it was last fetched. */
export function DataFreshness({
  updatedAt,
  isStale,
  className = "",
}: DataFreshnessProps) {
  const { t, i18n } = useTranslation();
  if (!isStale && !updatedAt) return null;
  return (
    <div
      className={`flex flex-wrap items-center gap-2 text-xs text-gray-400 ${className}`}
    >
      {isStale && (
        <span className="rounded-full border border-amber-700 bg-amber-900/40 px-2 py-0.5 text-amber-300">
          {t("status.stale")}
        </span>
      )}
      {updatedAt ? (
        <span>
          {t("status.lastUpdated")}{" "}
          {new Intl.DateTimeFormat(i18n.language, {
            hour: "2-digit",
            minute: "2-digit",
          }).format(new Date(updatedAt))}
        </span>
      ) : null}
    </div>
  );
}
