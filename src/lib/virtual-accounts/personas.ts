/**
 * The starter virtual Crew accounts: original fictional people, never modelled on a client, a
 * member or anyone real. Words only: no photo, cover or media of any kind (their picture is the
 * default avatar's initials), nothing posted, no stories, comments, follows or messages. Each one
 * is a free account; which ones are virtual is the admin's to see, never shown to the community. Bios are within the Crew's 150
 * characters; sports are the Crew's own list.
 */
export type Persona = {
  slug: string;
  first: string;
  last: string;
  bio: string;
  background: string;
  disciplines: Array<"powerlifting" | "bodybuilding" | "strength" | "glutes" | "fitness">;
};

export const STARTER_PERSONAS: Persona[] = [
  {
    slug: "maya.lifts",
    first: "Maya",
    last: "Okafor",
    bio: "Three years in and still chasing a squat that doesn't feel like a fight. Coffee first, chalk second.",
    background: "Fictional. Started lifting after university rec sports; trains four days a week, likes heavy squats and long rest times.",
    disciplines: ["powerlifting", "strength"],
  },
  {
    slug: "theo.trains",
    first: "Theo",
    last: "Larsen",
    bio: "Early shift, gym by 6. Bench is stuck and sleep is the main suspect. Open to theories.",
    background: "Fictional. Shift worker who trains early mornings; mostly upper/lower splits.",
    disciplines: ["strength", "bodybuilding"],
  },
  {
    slug: "priya.strong",
    first: "Priya",
    last: "Raman",
    bio: "Hip thrust PRs, long hill walks and getting better at cooking in bulk. Oatmeal is a lifestyle now.",
    background: "Fictional. Trains glutes and legs three days a week, walks daily, new to tracking food.",
    disciplines: ["glutes", "fitness"],
  },
  {
    slug: "diego.pulls",
    first: "Diego",
    last: "Marín",
    bio: "Ex-soccer, full-time deadlift convert. Local meets, loud playlists, zero patience for skipped warm-ups.",
    background: "Fictional. Former soccer player, two years into powerlifting, competes locally.",
    disciplines: ["powerlifting"],
  },
  {
    slug: "hannah.reps",
    first: "Hannah",
    last: "Reid",
    bio: "Back in the gym at 41 and stronger than I was at 30. Full body, three days, no drama.",
    background: "Fictional. Returned to the gym after a long break; full-body three days a week.",
    disciplines: ["fitness", "strength"],
  },
  {
    slug: "kofi.benches",
    first: "Kofi",
    last: "Mensah",
    bio: "Back day is my favourite day. Rows, pulldowns, more rows. Five days a week and I'm not mad about it.",
    background: "Fictional. Bodybuilding-style split, five days a week, loves high-rep back work.",
    disciplines: ["bodybuilding"],
  },
  {
    slug: "ellie.moves",
    first: "Ellie",
    last: "Novak",
    bio: "Year one. I write down every set because I don't trust my memory. Questions welcome, advice gently.",
    background: "Fictional. Beginner following a library plan, logs every set, asks lots of questions.",
    disciplines: ["fitness"],
  },
  {
    slug: "sam.at.home",
    first: "Sam",
    last: "Whitford",
    bio: "Garage gym, two kids, one rack. Lifts happen between bedtime and the baby monitor going off.",
    background: "Fictional. Trains at home with a rack, barbell and adjustable dumbbells.",
    disciplines: ["strength", "fitness"],
  },
  {
    slug: "aiyana.squats",
    first: "Aiyana",
    last: "Brooks",
    bio: "Prepping for my first meet next year. Pause squats are humbling and I'm weirdly into it.",
    background: "Fictional. Intermediate powerlifter prepping for a first meet next year.",
    disciplines: ["powerlifting", "glutes"],
  },
  {
    slug: "graham.masters",
    first: "Graham",
    last: "Ellis",
    bio: "58, lifting since my thirties. Warm-ups take longer than the work sets now and I've made peace with it.",
    background: "Fictional. Lifting since his thirties, now 58, trains three days and walks every day.",
    disciplines: ["strength", "powerlifting"],
  },
  {
    slug: "lena.builds",
    first: "Lena",
    last: "Hoffmann",
    bio: "Six-day split, a food scale and a lot of patience. Side delts are the long game.",
    background: "Fictional. Physique-focused, six-day push/pull/legs, careful with nutrition.",
    disciplines: ["bodybuilding"],
  },
  {
    slug: "jordan.newbie",
    first: "Jordan",
    last: "Pike",
    bio: "Six weeks in. Still sore, still showing up. Walks after work are doing more than I expected.",
    background: "Fictional. Brand new to training, follows a beginner plan, walks after work.",
    disciplines: ["fitness"],
  },
];
