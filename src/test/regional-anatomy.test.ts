import { describe, expect, it } from "vitest";
import { regionalExposures, TRAINING_SITES } from "@/lib/analytics/regional-anatomy";
const date = "2026-11-25T12:00:00";
const read = (rows: Parameters<typeof regionalExposures>[0]) => regionalExposures(rows,"2026-11-25","2026-11-25");
describe("regional exercise analytics", () => {
  it("covers every digit, including toes selectable only by name", () => {
    for (const key of ["thumb","index_finger","middle_finger","ring_finger","little_finger","big_toe","second_toe","third_toe","fourth_toe","little_toe","foot_sole","jaw_muscle","scalp"]) expect(TRAINING_SITES.some(s=>s.key===key)).toBe(true);
  });
  it("does not invent individual finger exposures from generic grip work", () => {
    const rows=read([{date,exercise_name:"Hand gripper",reps:10,primary_muscles:["forearms"]}]);
    expect(rows.map(r=>r.site).sort()).toEqual(["finger_flexors","grip"]);
    expect(new Set(rows.map(r=>r.log)).size).toBe(1);
    expect(rows.every(r=>r.side==="unspecified")).toBe(true);
  });
  it("uses explicitly named digits and side without claiming the other side", () => {
    expect(read([{date,exercise_name:"Left index finger extension",reps:12}])).toEqual(expect.arrayContaining([expect.objectContaining({site:"index_finger",side:"L",direct:true})]));
    expect(read([{date,exercise_name:"Right big toe extension",reps:10}]).map(r=>r.site).sort()).toEqual(["big_toe","toe_extensors"]);
  });
  it("distinguishes mobility, holds and normal strength; never guesses seconds", () => {
    const rows=read([{date,exercise_name:"Toe yoga",reps:8,counts_toward_volume:false},{date,exercise_name:"Plate pinch hold",duration_seconds:30},{date,exercise_name:"Dead hang",reps:1},{date,exercise_name:"Neck curl",reps:10}]);
    expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({site:"toes",kind:"mobility",seconds:null}),expect.objectContaining({site:"thumb",kind:"timed",seconds:30}),expect.objectContaining({exercise:"Dead hang",kind:"timed",seconds:null}),expect.objectContaining({site:"neck_flexors",kind:"strength"})]));
  });
  it("prefers primary credit for repeated tags and ignores no-log or out-of-period entries", () => {
    const rows=read([{date,exercise_name:"Custom exercise",reps:10,primary_muscles:["index_finger"],secondary_muscles:["Index finger","ring_finger"]},{date,exercise_name:"Toe curls",reps:0},{date:"2026-11-24T12:00:00",exercise_name:"Toe curls",reps:5},{date,exercise_name:"Close grip bench press",reps:5}]);
    expect(rows.map(r=>[r.site,r.direct])).toEqual([["index_finger",true],["ring_finger",false]]);
  });
  it("does not classify reverse wrist curls as flexor work", () => {
    expect(read([{date,exercise_name:"Reverse wrist curl",reps:10}]).map(r=>r.site)).toEqual(["wrist_extensors"]);
  });
});
