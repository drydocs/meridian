import { describe, expect, it } from "vitest";
import { DEFAULT_ALLOWED_ORIGIN } from "./constants";
import { parseAllowedOrigins } from "./cors";

describe("parseAllowedOrigins", () => {
  it("falls back to the default origin when unset", () => {
    expect(parseAllowedOrigins(undefined)).toEqual([DEFAULT_ALLOWED_ORIGIN]);
  });

  it("accepts a single origin", () => {
    expect(parseAllowedOrigins("https://app.example")).toEqual([
      "https://app.example",
    ]);
  });

  it("accepts a comma-separated list, trimming and dropping empty entries", () => {
    expect(
      parseAllowedOrigins(" http://localhost:3000 ,, https://app.example ,")
    ).toEqual(["http://localhost:3000", "https://app.example"]);
  });

  it("rejects a standalone wildcard", () => {
    expect(() => parseAllowedOrigins("*")).toThrow(
      'ALLOWED_ORIGIN contains wildcard "*" which is not permitted'
    );
  });

  it("rejects a wildcard inside a host or inside a list", () => {
    expect(() => parseAllowedOrigins("https://*.example.com")).toThrow(
      "wildcard"
    );
    expect(() => parseAllowedOrigins("https://a.example,*")).toThrow(
      "wildcard"
    );
  });

  it("rejects an empty list", () => {
    expect(() => parseAllowedOrigins("")).toThrow("at least one origin");
    expect(() => parseAllowedOrigins(" , ")).toThrow("at least one origin");
  });
});
