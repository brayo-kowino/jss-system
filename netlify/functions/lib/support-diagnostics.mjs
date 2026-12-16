export async function recordSupportDiagnostic(db, error, where, severity = "error") {
  const code = `EKA-SRV-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  await db.collection("error_logs").doc().set({
    code, kind: "server", severity, path: where,
    message: String(error?.message || error || "Unknown support failure").slice(0, 8192),
    stack: error?.stack ? String(error.stack).slice(0, 2000) : null,
    context: "{}", userAgent: "Netlify function", userId: null, schoolId: null, createdAt: new Date(),
  });
  return code;
}
