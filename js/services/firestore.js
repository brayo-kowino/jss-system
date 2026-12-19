// Business services share one online boundary. Only the explicitly supported
// draft paths in marks and attendance can save locally.
import * as sdk from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { requireOnline } from "./offline-store.js";
export * from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

async function confirmed(read) {
  const snapshot = await read;
  if (snapshot.metadata?.fromCache || snapshot.metadata?.hasPendingWrites) {
    throw Object.assign(new Error("Waiting for a confirmed server response."), { code: "unavailable" });
  }
  return snapshot;
}

export const getDoc = (...args) => confirmed(sdk.getDoc(...args));
export const getDocs = (...args) => confirmed(sdk.getDocs(...args));

function onlineWrite(name) {
  return async (...args) => {
    requireOnline();
    return sdk[name](...args);
  };
}
export const addDoc = onlineWrite("addDoc");
export const setDoc = onlineWrite("setDoc");
export const updateDoc = onlineWrite("updateDoc");
export const deleteDoc = onlineWrite("deleteDoc");
export const runTransaction = onlineWrite("runTransaction");
export function writeBatch(...args) {
  requireOnline();
  const batch = sdk.writeBatch(...args);
  const commit = batch.commit.bind(batch);
  batch.commit = async () => {
    requireOnline();
    return commit();
  };
  return batch;
}
