import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HeaderAction } from "@/components/ui/header-action";
import { OverlayHeader, withOverlayNavigation } from "@/components/ui/overlay-header";

const close = <HeaderAction action="close" />;

describe("overlay header navigation", () => {
  it("places one Close beside the first visible header through layout wrappers", () => {
    const markup = renderToStaticMarkup(withOverlayNavigation(
      <>
        <OverlayHeader className="sr-only">Accessible title</OverlayHeader>
        <section>
          <OverlayHeader>Log activity</OverlayHeader>
          <OverlayHeader>Later heading</OverlayHeader>
        </section>
      </>,
      OverlayHeader,
      close,
      "40px",
    ));

    expect(markup.match(/aria-label="Close"/g)).toHaveLength(1);
    expect(markup).toMatch(/<section><div[^>]*margin-block-start:40px[^>]*>.*aria-label="Close".*Log activity/);
  });

  it("keeps explicit one-step Back in place of the default Close", () => {
    const markup = renderToStaticMarkup(withOverlayNavigation(
      <OverlayHeader navigation={<HeaderAction label="Back to logging" />}>
        Activity history
      </OverlayHeader>,
      OverlayHeader,
      close,
    ));

    expect(markup).toContain('aria-label="Back to logging"');
    expect(markup).not.toContain('aria-label="Close"');
  });

  it("places Close before custom content and respects explicit dismissal opt-out", () => {
    const body = <section>Report symptom</section>;
    const markup = renderToStaticMarkup(withOverlayNavigation(body, OverlayHeader, close));
    expect(markup).toMatch(/^<header\b.*aria-label="Close".*<\/header><section>Report symptom/);
    expect(renderToStaticMarkup(withOverlayNavigation(body, OverlayHeader, null))).toBe(
      "<section>Report symptom</section>",
    );
  });
});
