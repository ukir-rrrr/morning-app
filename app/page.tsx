import { Suspense } from "react";
import { loadMorningData } from "@/lib/morning-data";
import { hasAccess } from "@/lib/passcode";
import PasscodeGate from "./_components/PasscodeGate";
import { Records, RecordsSkeleton } from "./_components/Records";
import WeatherScene from "./_components/WeatherScene";

async function MorningRecords() {
  return <Records data={await loadMorningData()} />;
}

async function GatedHome() {
  if (!(await hasAccess())) return <PasscodeGate />;
  return (
    <main className="screen">
      <WeatherScene />
      <Suspense fallback={<RecordsSkeleton />}>
        <MorningRecords />
      </Suspense>
    </main>
  );
}

export default function Home() {
  return (
    <Suspense fallback={<main className="screen" />}>
      <GatedHome />
    </Suspense>
  );
}
