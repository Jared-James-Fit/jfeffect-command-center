# Social music catalog: source provenance and release gate

The 12 track sources in scripts/audio-library are intended as original compositions for JF Effect. This document does not certify a rendered recording or transfer ownership.

The DSP toolkit references two upstream sample libraries:
- VSCO 2 Community Edition: https://github.com/sgossner/VSCO-2-CE/blob/master/LICENSE (CC0-1.0).
- Versilian Community Sample Library: https://versilian-studios.com/vcsl/ and https://github.com/sgossner/VCSL (CC0-1.0, including the woodblock and claves sample collection).

Use the exact npm archives documented in docs/licenses/rankings-music.md:
- @minicut/music-samples-1@1.0.0, SHA1 d678cd066a21fb17ba2481d1a87397b2417c5b24
- @minicut/music-samples-2@1.0.0, SHA1 61d449f0d46e672384564530895998a6fcae5ace

The isolated staging workflow verifies the archive hashes and package licence declarations, retains bundled licence files, renders through the existing catalog builder and checks all twelve encoded asset hashes. No storage upload, production deployment or rights approval occurs in that workflow.

Before marking a catalog entry available, inspect the retained licence files for each used sample family, check the source for any additional third-party material, listen to the encoded track, confirm JF Effect has rights to the composition and authorize in-app and social-post usage. Unverified or revoked tracks must not be offered or attached to posts.
