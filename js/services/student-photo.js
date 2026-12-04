import { auth } from "../firebase-config.js";

export async function loadStudentPhoto(reference) {
  const user = auth.currentUser;
  if (!user || !reference) return "";
  try {
    const response = await fetch("/api/student-photo", { method: "POST", cache: "no-store",
      headers: { Authorization: "Bearer " + await user.getIdToken(), "Content-Type": "application/json" },
      body: JSON.stringify({ reference }) });
    if (!response.ok) return "";
    const blob = await response.blob();
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    return auth.currentUser?.uid === user.uid ? data : "";
  } catch { return ""; }
}
