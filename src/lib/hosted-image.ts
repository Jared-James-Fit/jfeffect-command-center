/**
 * Site photos (`*.asset.json`) live in public/media/<asset id>/: `<name>.webp`
 * (the original, at most 1600 px wide) and one WebP per width in
 * HOSTED_WIDTHS (`<name>-480.webp`…, never upscaled past the original). They
 * were on Lovable's asset host (`/__l5e/assets-v1/…`, resized on request), which
 * Cloudflare doesn't serve: every one of these photos 404'd after the move
 * (Dec 10 2026). A 400 px tile still asks for a 400–800 px copy, not the
 * 1–2 MB original.
 *
 * Anything else (a bundled /assets/… file, another site's URL) is returned as
 * it is, with no srcset.
 */

const HOSTED_PATH = "/media/";

/** The widths every hosted photo has a copy at (public/media/<id>/<name>-<w>.webp). */
export const HOSTED_WIDTHS = [320, 480, 640, 960, 1280] as const;

export function isHostedImage(url: string | null | undefined): url is string {
  return typeof url === "string" && url.includes(HOSTED_PATH) && /\.webp(\?|$)/.test(url);
}

/** The hosted photo's copy at `width` px (the next stored width up, at most 1280), else the URL unchanged. */
export function hostedImageUrl(url: string, width: number): string {
  if (!isHostedImage(url)) return url;
  const w = HOSTED_WIDTHS.find((x) => x >= Math.round(width)) ?? HOSTED_WIDTHS[HOSTED_WIDTHS.length - 1];
  return url.split("?")[0].replace(/\.webp$/, `-${w}.webp`);
}

/** `srcset` for a hosted photo over the given widths; undefined for anything else. */
export function hostedSrcSet(url: string, widths: readonly number[] = HOSTED_WIDTHS): string | undefined {
  if (!isHostedImage(url)) return undefined;
  return widths.map((w) => `${hostedImageUrl(url, w)} ${w}w`).join(", ");
}

/**
 * `src` / `srcSet` / `sizes` for an `<img>`: `sizes` is how wide the image is
 * drawn (CSS), `fallback` the width for a browser that ignores srcset. A photo
 * that isn't hosted gets just its `src`.
 */
export function hostedImageProps(
  url: string,
  { sizes, fallback = 640, widths = HOSTED_WIDTHS }: { sizes: string; fallback?: number; widths?: readonly number[] },
): { src: string; srcSet?: string; sizes?: string } {
  if (!isHostedImage(url)) return { src: url };
  return { src: hostedImageUrl(url, fallback), srcSet: hostedSrcSet(url, widths), sizes };
}
