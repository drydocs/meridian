import { describe, expect, it } from "vitest";
import { decodeState, encodeState } from "../../lib/url-state";
import { defaultFormValues, presetValues } from "../../lib/scenario-form";
import type { ScenarioFormValues } from "../../lib/scenario-form";

describe("url-state", () => {
  const formValues: ScenarioFormValues = presetValues("trending", "buy-and-hold");

  describe("encodeState", () => {
    it("encodes history view without form values", () => {
      const hash = encodeState("history");
      expect(hash).toBe("#/view/history");
    });

    it("encodes comparison view without form values", () => {
      const hash = encodeState("comparison");
      expect(hash).toBe("#/view/comparison");
    });

    it("encodes single-run view with form values", () => {
      const hash = encodeState("single-run", formValues);
      expect(hash).toMatch(/^#\/view\/single-run\?s=/);
      const base64 = hash.split("s=")[1];
      expect(base64).toBeTruthy();
      // Verify it's valid base64url
      expect(base64).not.toMatch(/[+/=]/);
    });

    it("encodes single-run view without form values", () => {
      const hash = encodeState("single-run");
      expect(hash).toBe("#/view/single-run");
    });
  });

  describe("decodeState", () => {
    it("returns fallback for empty hash", () => {
      const state = decodeState("");
      expect(state.view).toBe("single-run");
      expect(state.fallback).toBe(true);
      expect(state.formValues).toBeUndefined();
    });

    it("returns fallback for malformed hash", () => {
      const state = decodeState("#/invalid");
      expect(state.view).toBe("single-run");
      expect(state.fallback).toBe(true);
    });

    it("decodes history view", () => {
      const state = decodeState("#/view/history");
      expect(state.view).toBe("history");
      expect(state.fallback).toBe(false);
      expect(state.formValues).toBeUndefined();
    });

    it("decodes comparison view", () => {
      const state = decodeState("#/view/comparison");
      expect(state.view).toBe("comparison");
      expect(state.fallback).toBe(false);
      expect(state.formValues).toBeUndefined();
    });

    it("decodes single-run view without s param as fallback", () => {
      const state = decodeState("#/view/single-run");
      expect(state.view).toBe("single-run");
      expect(state.fallback).toBe(true);
      expect(state.formValues).toBeUndefined();
    });

    it("decodes single-run view with valid s param", () => {
      const hash = encodeState("single-run", formValues);
      const state = decodeState(hash);
      expect(state.view).toBe("single-run");
      expect(state.fallback).toBe(false);
      expect(state.formValues).toBeDefined();
      expect(state.formValues?.regime).toBe("trending");
      expect(state.formValues?.strategyId).toBe("buy-and-hold");
    });

    it("returns fallback for corrupted base64", () => {
      const state = decodeState("#/view/single-run?s=invalid_base64!");
      expect(state.view).toBe("single-run");
      expect(state.fallback).toBe(true);
      expect(state.formValues).toBeUndefined();
    });

    it("returns fallback for invalid JSON in s param", () => {
      const corrupted = btoa("not json").replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
      const state = decodeState(`#/view/single-run?s=${corrupted}`);
      expect(state.view).toBe("single-run");
      expect(state.fallback).toBe(true);
      expect(state.formValues).toBeUndefined();
    });

    it("returns fallback for form values that fail scenario validation", () => {
      const invalidForm = {
        ...defaultFormValues(),
        startingCapital: "0", // Invalid: must be > 0
      };
      const hash = encodeState("single-run", invalidForm);
      const state = decodeState(hash);
      expect(state.view).toBe("single-run");
      expect(state.fallback).toBe(true);
      expect(state.formValues).toBeUndefined();
    });

    it("returns fallback for unknown view", () => {
      const state = decodeState("#/view/unknown");
      expect(state.view).toBe("single-run");
      expect(state.fallback).toBe(true);
    });

    it("handles base64url padding correctly", () => {
      // Test various padding scenarios
      const hash = encodeState("single-run", formValues);
      const state = decodeState(hash);
      expect(state.fallback).toBe(false);
    });
  });

  describe("round trip", () => {
    it("encodes and decodes form values correctly", () => {
      const hash = encodeState("single-run", formValues);
      const state = decodeState(hash);
      expect(state.formValues).toEqual(formValues);
    });

    it("preserves all form fields", () => {
      const customValues: ScenarioFormValues = {
        ...formValues,
        windowStart: "2024-01-01T00:00:00Z",
        windowEnd: "2024-12-31T23:59:59Z",
        windowStep: "P1D",
        assets: "USDC, EURC",
        cashRateAnnual: "0.055",
      };
      const hash = encodeState("single-run", customValues);
      const state = decodeState(hash);
      expect(state.formValues).toEqual(customValues);
    });
  });
});