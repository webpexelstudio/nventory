import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

export async function authorizeAdminApi() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return {
      error: Response.json({ error: "Supabase URL and anon key must be configured." }, { status: 500 }),
    } as const;
  }

  const cookieStore = await cookies();
  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (cookiesToSet) => {
        for (const { name, value, options } of cookiesToSet) {
          cookieStore.set(name, value, options);
        }
      },
    },
  });

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) {
    return { error: Response.json({ error: "Sign in is required." }, { status: 401 }) } as const;
  }

  const { data: profile, error: profileError } = await supabase
    .from("user_profiles")
    .select("role, is_active")
    .eq("user_id", userData.user.id)
    .maybeSingle();

  if (profileError) {
    return {
      error: Response.json(
        { error: `Could not verify administrator role: ${profileError.message}` },
        { status: 500 }
      ),
    } as const;
  }
  if (profile?.role !== "admin" || !profile.is_active) {
    return { error: Response.json({ error: "Administrator access is required." }, { status: 403 }) } as const;
  }

  return { supabase, user: userData.user } as const;
}
