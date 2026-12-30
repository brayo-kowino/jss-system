export const ADMIN_HOME = "/admin/";
export const ADMIN_SIGN_IN = "/admin-sign-in/";
export const ADMIN_ENTRY = import.meta.env.PROD ? ADMIN_SIGN_IN : ADMIN_HOME;
export const SCHOOL_HOME = "/app/";
export const PLATFORM_PATHS = new Set([
  "/schools", "/platform-tickets", "/platform-announcements", "/platform-error-logs", "/platform-settings",
]);
