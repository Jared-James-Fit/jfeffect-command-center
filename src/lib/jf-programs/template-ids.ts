/**
 * Each program's fixed id: a UUID (v5 layout) hashed from "jf-effect-library:"
 * + its slug. Written out so the app never needs a hash at runtime; the test
 * re-derives every one (stableUuid in sql.ts).
 */
export const JF_TEMPLATE_IDS: Record<string, string> = {
  "jf-strength-foundation": "642972ad-d197-51d1-b272-85f37b3b0911",
  "jf-strength-development": "10791be4-dd5b-5183-b724-75d750971b25",
  "jf-elite-powerlifting": "4df8c2ce-476e-5a99-9550-6244dd931111",
  "jf-muscle-foundation": "2f3cbdab-36f4-5e9b-b491-a4fcfe496a81",
  "jf-muscle-strength": "ce5ba49b-7172-59dd-8623-879c00872982",
  "jf-physique-specialization": "2c6afad5-83b8-5197-a9e4-0cbaae09442c",
  "jf-fitness-foundation": "7dcc2281-fcf3-51ac-ae3f-6cfcb559ea6a",
  "jf-glute-physique-builder": "f6125bc9-966d-5886-aed6-b35123edc9ba",
  "jf-advanced-physique": "f75d80f5-2a09-562a-9c9c-bbdbb55b9261",
  "jf-bodyweight-foundation": "0d6dc03d-cd4f-5ab1-9e53-f1cfeda2232e",
  "jf-dumbbell-muscle-builder": "9ef5e4b4-ac6f-5fad-b51f-d3390cc999e9",
  "jf-at-home-physique-builder": "967ca531-3098-5501-b3b7-9c2c571d2c4c",
};

/** Fixed ids, hashed from each slug like the strength library's (stableUuid in sql.ts; the test re-derives them). */
export const RUN_TEMPLATE_IDS: Record<string, string> = {
  "jf-run-foundation": "95bbbe24-052d-5f0e-ac70-2d5936332b83",
  "jf-distance-builder": "7c8f6059-fa93-5bbb-af11-f8312ac3b18d",
  "jf-marathon-performance": "0801019d-2cb4-5a6a-8595-d7e73b1c7af4",
};
