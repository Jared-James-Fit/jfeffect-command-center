# JF Effect original audio catalog

Source scripts are not playable catalog entries. Build and verify them before
making them available to athletes.

1. Install Python packages numpy, scipy and soundfile plus ffmpeg/ffprobe.
2. Obtain the two pinned CC0 sample archives from the existing Rankings music
   pipeline. Verify the package checksums and retain the original licence
   files as documented in docs/licenses/rankings-music.md. Extract to
   JF_SAMPLES/s1/package and JF_SAMPLES/s2/package. Independently verify
   licensing for any additional instruments before release.
3. Run `JF_SAMPLES=/path/to/samples python3 scripts/audio-library/build_catalog.py --out /path/to/new/catalog`.
   This renders each track, enforces the existing signal-quality checks, encodes
   AAC and stages a manifest including duration and checksums. A failed track
   aborts the entire catalogue; the output directory is never partially published.
4. Listen to all tracks and check licensing and post usage permissions before
   promoting the validated assets to the production asset store. Do not expose
   unrendered entries to users.

The staging command does not use Lovable credits, production credentials, or
automatically publish tracks. It deliberately keeps rights approval separate
from rendering.
