"use client";

import { useParams } from "next/navigation";
import ProgramFormPage from "@/components/ProgramFormPage";
import { libraryProgramStore } from "@/lib/programStore";
import { useAuth } from "@/contexts/AuthContext";

export default function EditProgramPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  return (
    <ProgramFormPage
      mode="edit"
      programId={id}
      makeStore={libraryProgramStore}
      title="Modifica programma"
      // The coach's own training: "Invia a Garmin" goes to their own watch.
      garminAthleteId={user?.uid}
    />
  );
}
