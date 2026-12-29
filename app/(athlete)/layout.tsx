"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/contexts/AuthContext";
import AthleteBottomNav from "@/components/AthleteBottomNav";
import LoadingSpinner from "@/components/LoadingSpinner";

export default function AthleteLayout({ children }: { children: React.ReactNode }) {
  const { user, role, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace("/auth");
    } else if (role === "coach") {
      router.replace("/dashboard");
    } else if (role === null) {
      // Signed in but not linked to any athlete profile: the pages here would
      // load forever. /onboarding explains what to do.
      router.replace("/onboarding");
    }
  }, [user, role, loading, router]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface-base">
        <LoadingSpinner />
      </div>
    );
  }

  if (!user || role !== "athlete") return null;

  return (
    <div className="min-h-screen bg-surface-base">
      <main className="max-w-lg mx-auto pb-nav">{children}</main>
      <AthleteBottomNav />
    </div>
  );
}
