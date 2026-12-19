import type { Context } from "https://edge.netlify.com";
import { getAccessToken, getFsDoc, jsonResponse } from "./lib/firestore-rest.ts";
import { checkRateLimit, clientIp, rateLimitedResponse } from "./lib/rate-limit.ts";
import { activeSubscription } from "../functions/lib/session-policy.mjs";

function select(record: Record<string, any>, fields: string[]) {
  return Object.fromEntries(fields.filter(key => ["string", "boolean", "number"].includes(typeof record?.[key]))
    .map(key => [key, record[key]]));
}

export default async function handler(request: Request, context: Context) {
  if (request.method !== "POST") return jsonResponse({ error: "POST required." }, 405);
  const limit = await checkRateLimit("shared-timetable:" + clientIp(request, context), 30, 60);
  if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);
  const body = await request.json().catch(() => null);
  if (typeof body?.shareId !== "string" || !/^sec_[a-zA-Z0-9_-]{10,80}$/.test(body.shareId)) {
    return jsonResponse({ error: "Invalid timetable link." }, 400);
  }
  const unavailable = () => jsonResponse({ error: "This timetable is unavailable or has expired." }, 404);
  const token = await getAccessToken();
  const share = await getFsDoc(token, "shared_timetables/" + body.shareId);
  if (!share?.schoolId || !(Date.parse(share.createdAt) + 30 * 86400000 > Date.now())) return unavailable();
  const school = await getFsDoc(token, "schools/" + encodeURIComponent(share.schoolId));
  if (!activeSubscription(school)) return unavailable();
  if (share.pin) {
    if (body.pin == null) return jsonResponse({ pinRequired: true }, 200);
    const attempts = await checkRateLimit("shared-timetable-pin:" + body.shareId, 8, 300);
    if (!attempts.allowed) return rateLimitedResponse(attempts.retryAfterSeconds);
    if (typeof body.pin !== "string" || body.pin !== share.pin) return jsonResponse({ error: "Incorrect PIN." }, 403);
  }
  const rows = (name: string, fields: string[]) => Array.isArray(share[name]) ? share[name].map(row => select(row, fields)) : [];
  return jsonResponse({
    ...select(share, ["title", "subTitle", "type", "useNamedRooms"]),
    schoolInfo: select(share.schoolInfo, ["name", "motto", "logoUrl", "address", "phone", "email", "academicYear", "term"]),
    cohorts: rows("cohorts", ["grade", "stream"]),
    periods: rows("periods", ["id", "name", "startTime", "endTime", "isBreak", "weekday", "curriculumStage"]),
    slots: rows("slots", ["grade", "stream", "day", "periodId", "subjectCode", "subjectName", "teacherName", "room", "isActivity", "isDouble", "isFree", "category"]),
  }, 200);
}
export const config = { path: "/api/shared-timetable" };
