// One-time, explicitly requested preferences. Run inside the deployed container with --apply.
const preferences = {
  ridesPerWeek: 2,
  weeklyCyclingMinMinutes: 240,
  weeklyCyclingMaxMinutes: 360,
  minimumRideMinutes: 90,
  strengthSessionsPerWeek: 0,
  strengthSessionMinutes: 30,
  consolidationNote: "Consolidar una salida de 45–50 km por semana y volver a completar 60 km.",
};
if (!process.argv.includes("--apply")) {
  console.log(JSON.stringify({ goal:"Completar 100 km", targetDate:null, supportingGoal:"Perder grasa", preferredRideDays:[3,6], preferences },null,2));
} else {
  const { db } = await import(`${process.cwd()}/dist/server/server/db.js`);
  const id = "requested-endurance-100km-2026-10-14";
  if (db.prepare("SELECT 1 FROM data_migrations WHERE id=?").get(id)) console.log("Las preferencias ya se aplicaron; se conservan los cambios posteriores.");
  else db.transaction(() => {
    const now = new Date().toISOString();
    const profile = db.prepare("SELECT available_days days FROM coach_profile WHERE id=1").get();
    const days = [...new Set([...JSON.parse(profile.days),3,6])].sort();
    db.prepare("UPDATE coach_profile SET training_preferences=?,weekly_minutes_available=360,preferred_ride_days='[3,6]',available_days=?,updated_at=? WHERE id=1").run(JSON.stringify(preferences),JSON.stringify(days),now);
    db.prepare("UPDATE coaching_goals SET priority='supporting',updated_at=? WHERE active=1 AND priority='primary'").run(now);
    db.prepare("INSERT INTO coaching_goals(id,kind,priority,title,target_value,target_unit,target_date,notes,active,created_at,updated_at) VALUES (?,'endurance','primary','Completar 100 km',100,'km',NULL,?,1,?,?)").run(id,preferences.consolidationNote,now,now);
    db.prepare("INSERT INTO data_migrations(id,applied_at) VALUES (?,?)").run(id,now);
    console.log("Objetivo 100 km y preferencias guardados; planes aprobados y experiencia conservados.");
  })();
  db.close();
}
