export function normalizePublicOfficeEmail(value) {
  const email = typeof value === "string" ? value.trim() : "";
  return email.length <= 254 && /^[A-Za-z0-9.!_+-]+@[A-Za-z0-9-]+(?:[.][A-Za-z0-9-]+)+$/.test(email) ? email : "";
}

export function normalizePublicOfficePhone(value) {
  const phone = typeof value === "string" ? value.trim() : "";
  if (phone.length > 32 || !/^[+]?[-0-9 ().]+$/.test(phone)) return "";
  const number = phone.replace(/[ ().-]/g, "");
  return /^[+]?[0-9]{7,15}$/.test(number) ? number : "";
}
