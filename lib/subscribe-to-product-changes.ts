import { supabase } from "@/lib/supabase";

export const subscribeToProductChanges = (onChange: () => void) => {
  const channel = supabase
    .channel(`products-live-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "products" }, onChange)
    .subscribe((status, error) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        console.error("Product change subscription issue:", status, error);
      }
    });

  return () => {
    void supabase.removeChannel(channel);
  };
};
