import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ApyDial, APY_DIAL_MAX } from "../../components/ui/ApyDial";
import {
  ConvergenceGlyph,
  type GlyphKind,
} from "../../components/ui/ConvergenceGlyph";
import { Notice } from "../../components/ui/Notice";

describe("ApyDial", () => {
  it("fills the outer arc in proportion to the APY", () => {
    render(<ApyDial apy={APY_DIAL_MAX / 2} />);
    const fill = screen.getByTestId("apy-dial-fill");
    // Half the scale ends the arc at the top of the dial.
    expect(fill.getAttribute("d")).toMatch(/^M10 100 A90 90 0 0 1 100 10/);
  });

  it("clamps an APY above the scale to a full arc", () => {
    render(<ApyDial apy={APY_DIAL_MAX * 3} />);
    expect(screen.getByTestId("apy-dial-fill").getAttribute("d")).toMatch(
      /190 100$/
    );
  });

  it.each([0, -4, Number.NaN])("draws no fill for %s", (apy) => {
    render(<ApyDial apy={apy} />);
    expect(screen.queryByTestId("apy-dial-fill")).toBeNull();
    expect(screen.getByTestId("apy-dial")).toBeDefined();
  });

  it("is hidden from assistive technology", () => {
    render(<ApyDial apy={8} />);
    expect(screen.getByTestId("apy-dial").getAttribute("aria-hidden")).toBe(
      "true"
    );
  });
});

describe("ConvergenceGlyph", () => {
  it.each<GlyphKind>(["settled", "partial", "offset", "break"])(
    "renders the %s glyph as a decorative svg",
    (kind) => {
      const { container } = render(<ConvergenceGlyph kind={kind} />);
      const svg = container.querySelector("svg");
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
      expect(container.querySelectorAll("path").length).toBeGreaterThan(1);
    }
  );
});

describe("Notice", () => {
  it("renders the error tone and omits the button without an action", () => {
    render(
      <Notice tone="error" glyph="break" testId="notice">
        Vaults failed
      </Notice>
    );
    expect(screen.getByTestId("notice").className).toContain("#f0686f");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows its message with the alert role by default", () => {
    render(
      <Notice glyph="break" testId="notice">
        Something failed
      </Notice>
    );
    const notice = screen.getByTestId("notice");
    expect(notice.getAttribute("role")).toBe("alert");
    expect(notice.textContent).toContain("Something failed");
  });

  it("runs the action and can be disabled", () => {
    const onAction = vi.fn();
    const { rerender } = render(
      <Notice
        glyph="partial"
        role="status"
        actionLabel="Retry"
        onAction={onAction}
      >
        Position unavailable
      </Notice>
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onAction).toHaveBeenCalledOnce();

    rerender(
      <Notice
        glyph="partial"
        role="status"
        actionLabel="Retry"
        onAction={onAction}
        actionDisabled
      >
        Position unavailable
      </Notice>
    );
    expect(
      (screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
  });

  it("renders no button without an action", () => {
    render(<Notice glyph="offset">Wrong network</Notice>);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
