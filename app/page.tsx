import { Suspense } from "react";
import { loadMorningData } from "@/lib/morning-data";
import { Records, RecordsSkeleton } from "./_components/Records";
import WeatherScene from "./_components/WeatherScene";

async function MorningRecords() {
  return <Records data={await loadMorningData()} />;
}

export default function Home() {
  return (
    <main className="screen">
      <WeatherScene />
      <Suspense fallback={<RecordsSkeleton />}>
        <MorningRecords />
      </Suspense>
    </main>
  );
}
