export function isReleaseSource(path: string): boolean;
export function fingerprintSourceBlobs(blobs: Iterable<readonly [path: string, blob: string]>): string;
export function fingerprintWorkingSource(root: string): string;
