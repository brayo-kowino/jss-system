export const ADMIN_DEFAULT_PATH = "/overview";

export const adminRoutes = {
  "/overview": { title: "Overview", icon: "space_dashboard", view: () => import("./overview.js") },
  "/schools": { title: "Schools", icon: "domain", view: () => import("../../views/schools.js") },
  "/platform-tickets": { title: "Support tickets", icon: "confirmation_number", view: () => import("../../views/platform-tickets.js") },
  "/platform-announcements": { title: "Announcements", icon: "campaign", view: () => import("../../views/platform-announcements.js") },
  "/platform-error-logs": { title: "Error logs", icon: "monitor_heart", view: () => import("../../views/platform-error-logs.js") },
  "/platform-settings": { title: "Settings", icon: "settings", view: () => import("../../views/platform-settings.js") },
  "/change-password": { title: "Change password", view: () => import("../../views/change-password.js") },
};
