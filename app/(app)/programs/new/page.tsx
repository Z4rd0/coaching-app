"use client";

import ProgramFormPage from "@/components/ProgramFormPage";
import { libraryProgramStore } from "@/lib/programStore";
import { useAuth } from "@/contexts/AuthContext";

export default function NewProgramPage() {
  const { user } = useAuth();
  return (
    <ProgramFormPage
      mode="create"
      makeStore={libraryProgramStore}
      title="Nuovo programma"
      // Made active, it goes to the coach's own Garmin (next 7 days).
      garminAthleteId={user?.uid}
    />
  );
}
