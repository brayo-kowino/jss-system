// The login picker and the settings editor use the same school code prefix.
export const SLUG_PREFIX = "ees";

// School codes are shared by the public lookup and settings forms.
export function slugify(str = "") {
  return String(str)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-$/, "");
}

// The public endpoint returns published branding for active schools.
export async function getSchoolBySlug(slug) {
  const clean = slugify(slug);
  if (!clean) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(`/api/school-code?${new URLSearchParams({ code: clean })}`, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      throw Object.assign(new Error("School code lookup failed."), {
        status: response.status,
        retryAfterSeconds: Number(response.headers.get("Retry-After")),
      });
    }
    return (await response.json()).school;
  } finally {
    clearTimeout(timer);
  }
}
