"""The audio library's vocabulary (mirrors src/lib/audio/vocab.ts; audio-library.test.ts keeps them equal)."""

GENRES = [
    "phonk", "trap", "drill", "hip_hop", "boom_bap", "cinematic", "lofi", "house", "techno",
    "synthwave", "hardstyle", "edm", "pop", "rnb", "rock", "ambient", "other",
]
MOODS = [
    "aggressive", "hype", "dark", "epic", "focused", "confident", "uplifting", "playful",
    "nostalgic", "chill", "calm", "emotional",
]
# What it's for in training (the library's "training" shelves)
CATEGORIES = [
    "pr_attempt", "competition", "heavy_day", "volume", "cardio", "warm_up", "recovery",
    "rehab", "rest_day", "lifestyle", "cinematic_edit", "transformation",
]
