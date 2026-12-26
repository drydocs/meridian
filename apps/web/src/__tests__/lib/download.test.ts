import { describe, it, expect, vi, afterEach } from "vitest";
import { downloadTextFile } from "../../lib/download";

describe("downloadTextFile", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("creates a Blob object URL, clicks a download link, and revokes the URL", () => {
    const createObjectURL = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:meridian-test");
    const revokeObjectURL = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    let capturedAnchor: HTMLAnchorElement | null = null;
    const origAppend = document.body.appendChild.bind(document.body);
    vi.spyOn(document.body, "appendChild").mockImplementation((node) => {
      if (node instanceof HTMLAnchorElement) capturedAnchor = node;
      return origAppend(node);
    });

    downloadTextFile("report.csv", "a,b\n1,2", "text/csv;charset=utf-8");

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blobArg = createObjectURL.mock.calls[0]?.[0];
    expect(blobArg).toBeInstanceOf(Blob);
    expect(capturedAnchor).not.toBeNull();
    expect(capturedAnchor!.download).toBe("report.csv");
    expect(capturedAnchor!.href).toBe("blob:meridian-test");
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:meridian-test");
    expect(document.body.contains(capturedAnchor)).toBe(false);
  });
});
