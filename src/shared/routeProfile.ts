import type { RoutePoint } from "./contracts.js";

export const gradeColor = (grade: number | null) => grade === null ? "#939b9d" : grade < 3 ? "#80b52b" : grade < 6 ? "#efbd43" : grade < 10 ? "#ff8311" : "#bd343b";
export interface ProfileSample {
  distanceM: number; elevationM: number; grade: number | null; index: number; group: number;
  timeS: number; ascentM: number; descentM: number;
}
export interface ProfileClimb { start: number; end: number; kind: "up" | "down"; distanceM: number; elevationM: number; grade: number }
export interface RouteProfile { samples: ProfileSample[]; climbs: ProfileClimb[]; distances: number[]; times: number[]; distanceM: number; completeTime: boolean }
export function routeDistance(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) {
  const r = Math.PI / 180;
  const h = Math.sin((b.latitude - a.latitude) * r / 2) ** 2 + Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin((b.longitude - a.longitude) * r / 2) ** 2;
  return 6378137 * 2 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
}
export function buildRouteProfile(points: RoutePoint[]): RouteProfile {
  const distances: number[] = [], times: number[] = [];
  let distanceM = 0, timeS = 0, completeTime = true;
  points.forEach((p, i) => {
    if (i && !p.segmentStart) {
      const d = routeDistance(points[i - 1], p);
      if (Number.isFinite(d)) distanceM += d;
      const dt = p.timestamp && points[i - 1].timestamp ? (Date.parse(p.timestamp) - Date.parse(points[i - 1].timestamp!)) / 1000 : NaN;
      if (Number.isFinite(dt) && dt >= 0) timeS += dt; else completeTime = false;
    }
    distances.push(distanceM); times.push(timeS);
  });
  const samples: ProfileSample[] = [];
  let group = 0, start = 0;
  while (start < points.length) {
    if (points[start].elevationM === null || !Number.isFinite(points[start].elevationM)) { start++; continue; }
    let end = start;
    while (end + 1 < points.length && !points[end + 1].segmentStart && points[end + 1].elevationM !== null && Number.isFinite(points[end + 1].elevationM)) end++;
    const raw: ProfileSample[] = [];
    let cursor = start;
    const positions: number[] = [];
    for (let d = distances[start]; d < distances[end]; d += 25) positions.push(d);
    positions.push(distances[end]);
    for (const d of positions) {
      while (cursor < end && distances[cursor + 1] <= d) cursor++;
      const next = Math.min(cursor + 1, end);
      const span = distances[next] - distances[cursor];
      const t = span > 0 ? (d - distances[cursor]) / span : 0;
      raw.push({ distanceM: d, elevationM: points[cursor].elevationM! * (1 - t) + points[next].elevationM! * t,
        index: t < .5 ? cursor : next, group, grade: null, timeS: times[cursor] * (1 - t) + times[next] * t, ascentM: 0, descentM: 0 });
    }
    const smoothed = raw.map((sample, i) => {
      // Keep endpoints fixed: smoothing must not invent altitude at recording boundaries.
      if (i === 0 || i === raw.length - 1) return sample.elevationM;
      const window = raw.slice(Math.max(0, i - 2), i + 3).filter(p => Math.abs(p.distanceM - sample.distanceM) <= 50);
      return window.reduce((sum, p) => sum + p.elevationM, 0) / window.length;
    });
    raw.forEach((sample, i) => {
      sample.elevationM = smoothed[i];
      const left = Math.max(0, i - 2), right = Math.min(raw.length - 1, i + 2);
      const span = raw[right].distanceM - raw[left].distanceM;
      sample.grade = span >= 10 ? 100 * (smoothed[right] - smoothed[left]) / span : null;
      samples.push(sample);
    });
    start = end + 1; group++;
  }
  let ascentM = 0, descentM = 0;
  samples.forEach((p, i) => {
    const prev = samples[i - 1];
    if (prev?.group === p.group) { const delta = p.elevationM - prev.elevationM; ascentM += Math.max(0, delta); descentM += Math.max(0, -delta); }
    p.ascentM = ascentM; p.descentM = descentM;
  });
  const climbs: ProfileClimb[] = [];
  for (const kind of ["up", "down"] as const) {
    const sign = kind === "up" ? 1 : -1;
    let first = -1, last = -1, reverse = 0;
    const finish = () => {
      if (first >= 0 && last > first) {
        const distance = samples[last].distanceM - samples[first].distanceM;
        const height = sign * (samples[last].elevationM - samples[first].elevationM);
        if (distance >= 300 && height >= 20) climbs.push({ start: first, end: last, kind, distanceM: distance, elevationM: height, grade: sign * height / distance * 100 });
      }
      first = last = -1; reverse = 0;
    };
    samples.forEach((p, i) => {
      if (i && p.group !== samples[i - 1].group) finish();
      if (first >= 0 && i > 0) {
        reverse += Math.max(0, -sign * (p.elevationM - samples[i - 1].elevationM));
        if (p.distanceM - samples[last].distanceM >= 100 || reverse > 5) finish();
      }
      if (p.grade !== null && p.grade * sign >= 2) {
        if (first < 0) first = i;
        last = i; reverse = 0;
      }
    });
    finish();
  }
  return { samples, climbs: climbs.sort((a, b) => a.start - b.start), distances, times, distanceM, completeTime };
}
export function profileRange(profile: RouteProfile, start: number, end: number) {
  const a = profile.samples[Math.min(start, end)], b = profile.samples[Math.max(start, end)];
  if (!a || !b) return null;
  const distanceM = b.distanceM - a.distanceM, durationS = b.timeS - a.timeS;
  const ascentM = b.ascentM - a.ascentM, descentM = b.descentM - a.descentM;
  // Net altitude across a recording gap is not a measured slope.
  return { distanceM, durationS: profile.completeTime ? durationS : null, speedMps: profile.completeTime && durationS > 0 ? distanceM / durationS : null,
    ascentM, descentM, grade: distanceM > 0 && a.group === b.group ? (b.elevationM - a.elevationM) / distanceM * 100 : null };
}
