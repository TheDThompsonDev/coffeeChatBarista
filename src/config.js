import dotenv from "dotenv";

dotenv.config();

const requiredEnvironmentVariables = [
  "DISCORD_TOKEN",
  "DISCORD_CLIENT_ID",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_KEY",
];

for (const environmentVariableKey of requiredEnvironmentVariables) {
  if (!process.env[environmentVariableKey]) {
    throw new Error(
      `Missing required environment variable: ${environmentVariableKey}`,
    );
  }
}

function decodeJwtPayload(token) {
  const segments = token.split(".");
  if (segments.length !== 3) return null;

  const base64 = segments[1].replace(/-/g, "+").replace(/_/g, "/");
  const padLength = (4 - (base64.length % 4)) % 4;
  const paddedBase64 = base64 + "=".repeat(padLength);

  try {
    const payloadJson = Buffer.from(paddedBase64, "base64").toString("utf8");
    return JSON.parse(payloadJson);
  } catch {
    return null;
  }
}

if (process.env.SUPABASE_SERVICE_KEY.startsWith("sb_publishable_")) {
  throw new Error("SUPABASE_SERVICE_KEY must be a server-side key.");
}

const supabaseServiceKeyPayload = decodeJwtPayload(
  process.env.SUPABASE_SERVICE_KEY,
);
if (
  supabaseServiceKeyPayload?.role &&
  supabaseServiceKeyPayload.role !== "service_role"
) {
  throw new Error(
    `SUPABASE_SERVICE_KEY appears to be role "${supabaseServiceKeyPayload.role}". ` +
      "Use your Supabase service_role key, not anon/public.",
  );
}

export const discord = {
  token: process.env.DISCORD_TOKEN,
  clientId: process.env.DISCORD_CLIENT_ID,
};

export const supabase = {
  url: process.env.SUPABASE_URL,
  serviceKey: process.env.SUPABASE_SERVICE_KEY,
};

export const TIMEZONE_REGIONS = {
  AMERICAS: "AMERICAS",
  EMEA: "EMEA",
  APAC: "APAC",
};

export const VC_CONFIG = {
  totalVCs: 10,
  vcNamePrefix: "coffee-chat-",
};

export const MATCHING_CONFIG = {
  historyWeeks: 12,
  penaltyWeeks: 2,
};

const DEFAULT_SCHEDULE = {
  dayOfWeek: 1, // Monday
  startHour: 8,
  endHour: 14,
};

export const SIGNUP_WINDOW = {
  dayOfWeek: DEFAULT_SCHEDULE.dayOfWeek,
  startHour: DEFAULT_SCHEDULE.startHour,
  endHour: DEFAULT_SCHEDULE.endHour,
};
