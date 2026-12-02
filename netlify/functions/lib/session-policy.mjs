export function verifiedSession(profile, token, now = Date.now()) {
  if (!profile || ["suspended", "inactive"].includes(profile.status)) return false;
  const deviceRequired = ["admin", "super_admin"].includes(profile.role);
  const trusted = token.firebase?.sign_in_provider === "custom" && token.sessionVersion === 2
    && token.securityGeneration === (profile.securityGeneration || 0);
  return (!deviceRequired || (trusted && token.deviceApprovedUntilMs > now))
    && (!profile.twoFactorEnabled || (trusted && token.twoFactorVerifiedUntilMs > now));
}

export function activeSubscription(school, now = Date.now()) {
  if (!school || (school.status && school.status !== "active")) return false;
  const status = school.subscriptionStatus;
  const expiry = status === "trial" ? school.trialExpiresAt : school.subscriptionExpiresAt;
  return ["active", "trial"].includes(status) && new Date(expiry?.toDate?.() ?? expiry).getTime() > now;
}
