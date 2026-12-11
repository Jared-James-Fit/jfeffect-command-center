/**
 * Crew bios for the virtual accounts: written like people write their own (a habit, a gripe, a
 * goal), no two alike, nothing that says what the account is. Within the Crew's 150 characters.
 * The migration 20271206090000 writes the starter ones and fills empty ones from `BIO_POOL`;
 * an account's bio is its own once an admin edits it.
 */
export const STARTER_BIOS: Record<string, { old: string; bio: string }> = {
  "maya.lifts": { old: "Squats first, questions later. Year three of lifting.", bio: "Three years in and still chasing a squat that doesn't feel like a fight. Coffee first, chalk second." },
  "theo.trains": { old: "Chasing a cleaner bench and better sleep.", bio: "Early shift, gym by 6. Bench is stuck and sleep is the main suspect. Open to theories." },
  "priya.strong": { old: "Hip thrusts, hill walks and a lot of oatmeal.", bio: "Hip thrust PRs, long hill walks and getting better at cooking in bulk. Oatmeal is a lifestyle now." },
  "diego.pulls": { old: "Deadlift day is the best day. Prove me wrong.", bio: "Ex-soccer, full-time deadlift convert. Local meets, loud playlists, zero patience for skipped warm-ups." },
  "hannah.reps": { old: "Getting stronger at 41. One workout at a time.", bio: "Back in the gym at 41 and stronger than I was at 30. Full body, three days, no drama." },
  "kofi.benches": { old: "Bench, rows, repeat. Slowly building a bigger back.", bio: "Back day is my favourite day. Rows, pulldowns, more rows. Five days a week and I'm not mad about it." },
  "ellie.moves": { old: "First year lifting. Learning the big three.", bio: "Year one. I write down every set because I don't trust my memory. Questions welcome, advice gently." },
  "sam.at.home": { old: "Garage gym, two kids, no excuses. Most days.", bio: "Garage gym, two kids, one rack. Lifts happen between bedtime and the baby monitor going off." },
  "aiyana.squats": { old: "Paused squats build character.", bio: "Prepping for my first meet next year. Pause squats are humbling and I'm weirdly into it." },
  "graham.masters": { old: "Masters lifter. Warm-ups take longer every year.", bio: "58, lifting since my thirties. Warm-ups take longer than the work sets now and I've made peace with it." },
  "lena.builds": { old: "Shoulders and patience. Mostly patience.", bio: "Six-day split, a food scale and a lot of patience. Side delts are the long game." },
  "jordan.newbie": { old: "Week six. Still sore. Still showing up.", bio: "Six weeks in. Still sore, still showing up. Walks after work are doing more than I expected." },
};

export const BIO_POOL: string[] = [
  "Trying to out-deadlift last month's me. So far it's a tie.",
  "Lifts after the kids are asleep. Protein shakes are my love language.",
  "Rugby retired, barbell hired. Knees are filing a complaint.",
  "Home gym, one adjustable bench, a very patient dog.",
  "Slow progress is still progress. Writing that on the mirror.",
  "Lunch break lifter. Forty minutes, no phone, no mercy.",
  "Learning to love squats one ugly rep at a time.",
  "Strength first, aesthetics later. Maybe. We'll see.",
  "Post-injury comeback. Slower than I'd like, smarter than before.",
  "Night shift nurse. Train when I can, sleep when I must.",
  "Chasing a bodyweight bench. Currently chasing it from a distance.",
  "Runner who found the barbell and never went back.",
  "Meal prep Sundays, leg day Mondays, regret Tuesdays.",
  "Deadlift for the back, hip thrusts for the vibes.",
  "New to the gym, not new to showing up. Small wins add up.",
  "Dad strength in progress. Dad jokes already maxed out.",
  "Powerlifting for fun, spreadsheets for fun-er.",
  "Eating enough is the hardest lift I do.",
  "Soccer on weekends, strength work on weekdays.",
  "Aiming for a pull-up set I'm not embarrassed by.",
  "Big on form videos and small on ego. Mostly.",
  "College athlete turned regular person who still lifts a lot.",
  "Hybrid training: some running, some lifting, lots of snacks.",
  "Winter is for building. Spring is for pretending I planned it.",
];

/** A pool bio no other virtual account has, else the next one round the pool (never blank). */
export function pickBio(taken: Iterable<string | null | undefined>, seed = 0): string {
  const used = new Set([...taken].map((b) => (b ?? "").trim()));
  const n = BIO_POOL.length;
  for (let i = 0; i < n; i++) {
    const b = BIO_POOL[(seed + i) % n];
    if (!used.has(b)) return b;
  }
  return BIO_POOL[seed % n];
}
