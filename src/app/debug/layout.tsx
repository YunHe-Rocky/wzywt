import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { DebugNavigation } from "@/web/DebugNavigation";

export default async function DebugLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session.userId) {
    redirect("/login");
  }
  return <div className="diagnostic-edition"><DebugNavigation />{children}</div>;
}
