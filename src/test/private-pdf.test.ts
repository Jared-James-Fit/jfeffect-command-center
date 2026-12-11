import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { readPrivatePdf } from "@/lib/private-pdf.server";

describe("private PDF text", () => {
  it("keeps coaching lines and numbers and flags pages without text", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage();
    page.drawText("Squat opener 130 kg", { x: 50, y: 750, font });
    page.drawText("Leave time between attempts.", { x: 50, y: 725, font });
    pdf.addPage();
    expect(await readPrivatePdf(await pdf.save())).toEqual({
      text: "Squat opener 130 kg\nLeave time between attempts.",
      complete: false,
    });
  });
});
