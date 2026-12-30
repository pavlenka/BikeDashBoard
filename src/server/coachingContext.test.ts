import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
let db: Database.Database;
let context: typeof import("./coachingContext.js");
beforeAll(async () => { process.env.DATABASE_PATH=":memory:"; ({db}=await import("./db.js")); context=await import("./coachingContext.js"); });
beforeEach(() => {
  db.exec("DELETE FROM coach_cycle_reviews; DELETE FROM planned_sessions; DELETE FROM training_plans; DELETE FROM activities; DELETE FROM import_runs;");
  db.prepare("INSERT INTO import_runs(id,status,started_at) VALUES ('test','complete','2026-01-01')").run();
});
function ride(id:string,start:string,km:number|null,indoor=0) {
  db.prepare(`INSERT INTO activities(id,source_id,source_name,title,start_at,end_at,timezone,indoor,duration_s,distance_m,seen_import_id,created_at,updated_at) VALUES (?,?,'test','Test',?,?,'Europe/Madrid',?,5400,?,'test',?,?)`).run(id,id,start,start,indoor,km===null?null:km*1000,start,start);
}
describe("endurance context", () => {
  it("separates monthly maxima, cumulative records, indoor, null distances, and future rides", () => {
    ride('a','2026-07-18T10:00:00Z',55);
    ride('b','2026-08-01T10:00:00Z',48.7);
    ride('c','2026-09-27T10:00:00Z',63.4);
    ride('d','2026-10-14T10:00:00Z',28.5);
    ride('null','2026-10-13T10:00:00Z',null);
    ride('indoor','2026-10-12T10:00:00Z',100,1);
    ride('future','2026-11-01T10:00:00Z',120);
    const result=context.enduranceProgress('2026-10-14T12:00:00Z');
    expect(result.months).toHaveLength(6);
    expect(result.months.find(m=>m.period==='2026-08')).toMatchObject({maxDistanceM:48700,recordDistanceM:55000});
    expect(result.months.at(-1)).toMatchObject({rides:2,meanDistanceM:28500,maxDistanceM:28500,recordDistanceM:63400,incomplete:true});
    expect(result.recent).toMatchObject({rides:5,ridesOver45Km:3,ridesOver60Km:1});
    expect(result.indoor).toEqual({sessions:1,durationS:5400});
    expect(result.longest[0].id).toBe('c');
  });
  it("counts merged activities once and respects the local calendar", () => {
    ride('part','2026-08-31T22:30:00Z',20);
    ride('merged','2026-08-31T22:30:00Z',40);
    db.prepare("INSERT INTO activity_merges(activity_id,timezone,created_at) VALUES ('merged','Europe/Madrid','2026-09-01')").run();
    db.prepare("INSERT INTO activity_merge_parts(activity_id,merged_activity_id) VALUES ('part','merged')").run();
    expect(context.enduranceProgress('2026-09-02T10:00:00Z').months.at(-1)).toMatchObject({rides:1,maxDistanceM:40000});
  });
  it("handles an empty history without inventing zero averages", () => {
    const result=context.enduranceProgress('2026-10-14T12:00:00Z');
    expect(result.recordDistanceM).toBeNull();
    expect(result.recent.meanDistanceM).toBeNull();
    expect(result.longest).toEqual([]);
  });
  it("requires a completed cycle and explicit feedback review, independent of calibration validity", () => {
    const calibration='2026-08-01T00:00:00Z';
    expect(context.initialCycleState(calibration,'2026-10-14').reviewed).toBe(false);
    ride('ride','2026-09-02T10:00:00Z',40);
    db.prepare(`INSERT INTO training_plans(id,status,starts_on,ends_on,title,rationale,generated_by,created_at,approved_at) VALUES ('plan','active','2026-09-01','2026-09-28','test','test','deterministic','2026-08-31','2026-08-31')`).run();
    db.prepare(`INSERT INTO planned_sessions(id,plan_id,scheduled_date,sport,title,description,duration_s,rpe_target,status,matched_activity_id) VALUES ('session','plan','2026-09-02','cycling','test','test',5400,3,'completed','ride')`).run();
    expect(context.initialCycleState(calibration,'2026-10-14').eligiblePlanId).toBeNull();
    db.prepare(`INSERT INTO session_checkins(session_id,perceived_effort,fatigue,pain,pain_area,notes,created_at) VALUES ('session',3,2,0,'','','2026-09-02')`).run();
    expect(context.initialCycleState(calibration,'2026-09-15').eligiblePlanId).toBeNull();
    expect(context.initialCycleState(calibration,'2026-10-14')).toMatchObject({reviewed:false,eligiblePlanId:'plan'});
    db.prepare("UPDATE session_checkins SET fatigue=4").run();
    expect(context.initialCycleState(calibration,'2026-10-14').eligiblePlanId).toBeNull();
    db.prepare("UPDATE session_checkins SET fatigue=2").run();
    db.prepare("INSERT INTO coach_cycle_reviews(plan_id,reviewed_at) VALUES ('plan','2026-10-14')").run();
    expect(context.initialCycleState(calibration,'2026-10-14').reviewed).toBe(true);
    expect(context.initialCycleState('2026-10-15','2026-10-16').reviewed).toBe(false);
  });
});
