export function getSupabaseServerKey(): string {
  const key = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("Supabase server key is missing");
  return key;
}

export async function db<T>(path: string, body?: unknown, method = "POST"): Promise<T> {
  const url = process.env.SUPABASE_URL;
  if (!url) throw new Error("Supabase URL is missing");
  const key = getSupabaseServerKey();
  const headers: Record<string, string> = {
    apikey: key,
    "Content-Type": "application/json",
    Prefer: "return=representation",
  };
  // New sb_secret_* keys are API keys, not JWTs. They belong in `apikey`,
  // never in `Authorization: Bearer`. Legacy service_role keys are JWTs.
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;

  const response = await fetch(`${url.replace(/\/$/, "")}/rest/v1/${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers,
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`DB ${response.status}`);
  const text = await response.text();
  return (text ? JSON.parse(text) : null) as T;
}
