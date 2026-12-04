export function canReadGuardians(role) {
  return ["admin", "principal", "deputy_principal", "class_teacher", "registrar"].includes(role);
}

export function canReadReceipts(role) {
  return ["admin", "bursar"].includes(role);
}
