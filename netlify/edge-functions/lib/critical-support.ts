import { addFsDoc, commitFsDocs } from "./firestore-rest.ts";

// A critical ticket and its delivery record must arrive together. The
// scheduled mail worker retries the delivery if email is unavailable.
export async function createCriticalSupportTicket(token: string, fields: Record<string, unknown>): Promise<string> {
  const ticketId = crypto.randomUUID();
  const now = new Date();
  const created = await commitFsDocs(token, [
    { path: `support_tickets/${ticketId}`, fields: { ...fields, raisedAt: now }, currentDocument: { exists: false } },
    { path: `support_delivery/${ticketId}_critical-received`, fields: {
      kind: "critical-received", schoolId: fields.schoolId || null, ticketId,
      platform: true, status: "pending", attempts: 0, nextAttemptAt: now, createdAt: now,
    }, currentDocument: { exists: false } },
  ]);
  if (!created) throw new Error("Critical incident already exists");
  return ticketId;
}

export async function recordCriticalSupportFailure(token: string, error: unknown, where: string): Promise<void> {
  const failure = error instanceof Error ? error : new Error(String(error));
  await addFsDoc(token, "error_logs", {
    code: `EKA-EDGE-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
    kind: "server", severity: "critical", path: where,
    message: failure.message.slice(0, 8192), stack: failure.stack?.slice(0, 2000) || null,
    context: "{}", userAgent: "Netlify edge", userId: null, schoolId: null, createdAt: new Date(),
  });
}
