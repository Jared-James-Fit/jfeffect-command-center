import { describe, it, expect } from "vitest";
import { CREW_TOPICS, CREW_CONTENT_TYPES, COACH_SERVICES, preferencesDue, toggleChoice, cleanCoachLocations, supportsInPersonLocation, MAX_COACH_LOCATIONS } from "@/lib/crew-preferences";
describe("Crew preference foundation",()=>{
 it("has unique expandable topic keys and supports multiple disciplines",()=>{
  expect(new Set(CREW_TOPICS.map(x=>x.key)).size).toBe(CREW_TOPICS.length);
  expect(CREW_TOPICS.map(x=>x.key)).toEqual(expect.arrayContaining(["crossfit","weightlifting","hyrox","strongman","running","powerlifting"]));
  expect(CREW_CONTENT_TYPES.map(x=>x.key)).toContain("technique");
  expect(COACH_SERVICES.map(x=>x.key)).toEqual(expect.arrayContaining(["personal","online"]));
 });
 it("keeps selections optional and respects coach specialty limit",()=>{
  expect(toggleChoice(["a","b","c"],"d",3)).toEqual(["a","b","c"]);
  expect(toggleChoice(["a"],"a")).toEqual([]);
 });
 it("keeps ordered, optional public coach locations without duplicates",()=>{
   expect(cleanCoachLocations([" Selkirk, MB ","Winnipeg, MB","selkirk, mb","","  Iron   Image Gym  "])).toEqual(["Selkirk, MB","Winnipeg, MB","Iron Image Gym"]);
   expect(cleanCoachLocations([])).toEqual([]);
   expect(cleanCoachLocations(Array.from({length:15},(_,i)=>`City ${i}`))).toHaveLength(MAX_COACH_LOCATIONS);
   expect(cleanCoachLocations(["x".repeat(81)])).toEqual([]);
   expect(supportsInPersonLocation("personal")).toBe(true);
   expect(supportsInPersonLocation("online")).toBe(false);
 });
 it("asks once after 90 days and respects snoozes",()=>{
  const base={interests:[],content_types:[],confirmed_at:null,remind_after:null,enabled:false};
  const now=Date.parse("2026-12-08T00:00:00Z");
  expect(preferencesDue(base,now)).toBe(true);
  expect(preferencesDue({...base,confirmed_at:new Date(now-89*86400000).toISOString()},now)).toBe(false);
  expect(preferencesDue({...base,confirmed_at:new Date(now-90*86400000).toISOString()},now)).toBe(true);
  expect(preferencesDue({...base,remind_after:new Date(now+86400000).toISOString()},now)).toBe(false);
 });
});
