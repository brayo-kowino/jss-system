// Run under a verified administrator identity during the coordinated cutover.
import { FieldValue, Timestamp, FieldPath } from "firebase-admin/firestore";
import { supportStore } from "../netlify/functions/lib/support-store.mjs";

import { pathToFileURL } from "node:url";

export async function migrateSecurityData(db, apply = false) {
  const counts = {};
  async function migrate(ref, transform) {
    const changed = await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) return false;
      const writes = transform(snap.data(), ref);
      if (!writes.length) return false;
      if (apply) {
        for (const [target, fields] of writes) tx.set(target, fields, { merge: true });
      }
      return true;
    });
    if (changed) counts[ref.parent.id] = (counts[ref.parent.id] || 0) + 1;
  }
  async function scan(name, transform) {
    let last;
    for (;;) {
      let query = db.collection(name).orderBy(FieldPath.documentId()).limit(100);
      if (last) query = query.startAfter(last);
      const page = await query.select().get();
      for (const snapshot of page.docs) await migrate(snapshot.ref, transform);
      if (page.size < 100) break;
      last = page.docs.at(-1);
    }
  }

  await migrate(db.doc("platform_settings/email"), (data, ref) => {
    if (!Object.hasOwn(data, "smtpPass")) return [];
    return [[ref.collection("private").doc("credentials"), { smtpPass: data.smtpPass || "" }], [ref, { smtpPass: FieldValue.delete() }]];
  });
  await scan("schools", (data, ref) => {
    const patch = {};
    const writes = [];
    const providers = data.notificationProviders;
    const secrets = {};
    if (providers?.gmail && Object.hasOwn(providers.gmail, "appPassword")) {
      secrets.appPassword = providers.gmail.appPassword || "";
      patch.notificationProviders = { gmail: { appPassword: FieldValue.delete(), configured: Boolean(secrets.appPassword) } };
    }
    if (providers?.africasTalking && Object.hasOwn(providers.africasTalking, "apiKey")) {
      secrets.apiKey = providers.africasTalking.apiKey || "";
      patch.notificationProviders ??= {};
      patch.notificationProviders.africasTalking = { apiKey: FieldValue.delete(), configured: Boolean(secrets.apiKey) };
    }
    if (Object.keys(secrets).length) writes.push([ref.collection("private").doc("providers"), secrets]);
    if (data.pendingTransfer && !data.pendingTransfer.invitationId) patch.pendingTransfer = null;
    for (const key of ["subscriptionExpiresAt", "trialExpiresAt"]) {
      if (typeof data[key] === "string") {
        const ms = Date.parse(data[key]);
        if (!Number.isFinite(ms)) throw new Error("Invalid expiry on school " + ref.id);
        patch[key] = Timestamp.fromMillis(ms);
      }
    }
    if (Object.keys(patch).length) writes.push([ref, patch]);
    return writes;
  });
  await scan("users", (data, ref) => {
    if (!Object.hasOwn(data, "twoFactorSecret") && !Object.hasOwn(data, "twoFactorBackupCodes")) return [];
    const writes = [];
    if (data.twoFactorEnabled) {
      if (!data.twoFactorSecret) throw new Error("Missing factor requires verified recovery for " + ref.id);
      writes.push([ref.collection("security_private").doc("factor"), { secret: data.twoFactorSecret, backupHashes: [] }]);
    }
    writes.push([ref, { twoFactorSecret: FieldValue.delete(), twoFactorBackupCodes: FieldValue.delete() }]);
    return writes;
  });
  return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apply = process.argv.includes("--apply");
  const counts = await migrateSecurityData(supportStore().db, apply);
  console.log(apply ? "Migrated document counts" : "Dry-run document counts", counts);
}
