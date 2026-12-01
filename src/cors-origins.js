// Resolve only exact origins for the admin API. Preview deployments must not
// inherit the stable production hostname from Vercel's project-level variable.
export function getAllowedOrigins(env = process.env) {
  const configuredOrigins = String(env.ADMIN_ORIGIN || "")
    .split(",")
    .map(value => value.trim())
    .filter(Boolean);
  const vercelOrigins = [
    env.VERCEL_URL,
    env.VERCEL_BRANCH_URL,
    env.VERCEL_ENV === "production" ? env.VERCEL_PROJECT_PRODUCTION_URL : null
  ]
    .filter(Boolean)
    .map(value => /^https?:\/\//i.test(value) ? new URL(value).origin : `https://${value}`);
  return new Set([...configuredOrigins, ...vercelOrigins]);
}
