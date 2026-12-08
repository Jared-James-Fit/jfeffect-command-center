import { describe, it, expect } from "vitest";
import { CREW_TOPICS, CREW_CONTENT_TYPES, COACH_SERVICES, preferencesDue, toggleChoice } from "@/lib/crew-preferences";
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
 it("asks once after 90 days and respects snoozes",()=>{
  const base={interests:[],content_types:[],confirmed_at:null,remind_after:null,enabled:false};
  const now=Date.parse("2026-12-08T00:00:00Z");
  expect(preferencesDue(base,now)).toBe(true);
  expect(preferencesDue({...base,confirmed_at:new Date(now-89*86400000).toISOString()},now)).toBe(false);
  expect(preferencesDue({...base,confirmed_at:new Date(now-90*86400000).toISOString()},now)).toBe(true);
  expect(preferencesDue({...base,remind_after:new Date(now+86400000).toISOString()},now)).toBe(false);
 });
});
