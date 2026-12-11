import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TOAST_PWA_SAFE_AREA_TOP } from "@/lib/notifications-page-layout";

const styles = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
const birthdayWidget = readFileSync(
  resolve(process.cwd(), "src/components/upcoming-birthdays-widget.tsx"),
  "utf8",
);

describe("birthday toast safe-area contract", () => {
  it("keeps a status-area fallback when standalone PWA safe-area values arrive late", () => {
    expect(TOAST_PWA_SAFE_AREA_TOP).toContain("max(3.5rem, env(safe-area-inset-top))");
    // Toasts moved to bottom-center (ios-edge-room.test.ts): the toaster clears the home
    // indicator with a fixed 12px floor and a 0px fallback when the safe-area value is late.
    expect(styles).toContain(
      "--toast-bottom: calc(12px + max(env(safe-area-inset-bottom, 0px), var(--keyboard-layout-inset, 0px), var(--toast-controls)));",
    );
  });

  it("keeps the birthday notification content and one-toast-per-day guard unchanged", () => {
    expect(birthdayWidget).toContain("bday-toast:${todayLocalISO()}");
    expect(birthdayWidget).toContain("🎂 Birthday today: ${names}");
    expect(birthdayWidget).toContain("Customize their card or send a message from the dashboard.");
  });
});
