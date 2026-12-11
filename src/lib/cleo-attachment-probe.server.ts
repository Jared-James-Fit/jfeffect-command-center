/**
 * Which attachment formats OpenAI's chat completions accept, per model (a tiny PNG
 * and a one-page PDF), on the OpenAI key (`key` is OPENAI_API_KEY). Run from the
 * voice-check hook so Cleo's attachment handling is picked from what actually works.
 * (The Lovable gateway's Gemini cases, PDFs as images and WebM clips, went with the gateway.)
 */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAYklEQVR4nO3PMQ0AIADAMEAI/qUgCxEcDcmqYJtn7/GzpQNeNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaBdQ3UBhOjh6FcAAAAASUVORK5CYII=";
const PDF = "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA2MTIgNzkyXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA5MiA+PgpzdHJlYW0KQlQgL0YxIDEyIFRmIDQwIDcwMCBUZCAoQmxvb2R3b3JrOiBGZXJyaXRpbiAxOCBuZy9tTCAobG93KS4gVml0YW1pbiBEIDIyIG5nL21MIChsb3cpLikgVGogRVQKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9UeXBlIC9Gb250IC9TdWJ0eXBlIC9UeXBlMSAvQmFzZUZvbnQgL0hlbHZldGljYSA+PgplbmRvYmoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDExNSAwMDAwMCBuIAowMDAwMDAwMjQxIDAwMDAwIG4gCjAwMDAwMDAzODMgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA2IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgo0NTMKJSVFT0YK";

type Part = Record<string, unknown>;
const image = (mime: string, b64: string): Part => ({ type: "image_url", image_url: { url: `data:${mime};base64,${b64}` } });
const file = (mime: string, b64: string, filename: string): Part => ({ type: "file", file: { filename, file_data: `data:${mime};base64,${b64}` } });

export async function probeAttachmentFormats(key: string) {
  const cases: Array<{ name: string; model: string; part: Part; ask: string }> = [
    { name: "png image_url", model: "gpt-5.5", part: image("image/png", PNG), ask: "What colour is this image? One word." },
    { name: "pdf file", model: "gpt-5.5", part: file("application/pdf", PDF, "labs.pdf"), ask: "What is the ferritin value? Just the number and unit." },
  ];
  const out: Array<{ name: string; model: string; status: number; answer: string }> = [];
  await Promise.all(
    cases.map(async (c) => {
      try {
        const res = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
          body: JSON.stringify({ model: c.model, messages: [{ role: "user", content: [{ type: "text", text: c.ask }, c.part] }] }),
          signal: AbortSignal.timeout(45_000),
        });
        const text = await res.text();
        let answer = text.slice(0, 200);
        try {
          answer = String(JSON.parse(text)?.choices?.[0]?.message?.content ?? answer).slice(0, 200);
        } catch {
          // not JSON
        }
        out.push({ name: c.name, model: c.model, status: res.status, answer });
      } catch (e: any) {
        out.push({ name: c.name, model: c.model, status: 0, answer: String(e?.message ?? e).slice(0, 200) });
      }
    }),
  );
  return out;
}
