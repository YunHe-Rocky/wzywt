"use client";

import { Suspense } from "react";
import { HeroGrid } from "@/web/components/hero/HeroGrid";
import { PageEntrance } from "@/web/components/layout/PageEntrance";

export default function HeroesPage() {
  return (
    <PageEntrance>
      <Suspense fallback={<p className="page-shell page-shell--wide" role="status">正在读取英雄…</p>}>
        <HeroGrid />
      </Suspense>
    </PageEntrance>
  );
}
