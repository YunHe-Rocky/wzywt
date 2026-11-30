import "./globals.css";
import "@/web/styles/arena.css";
import "@/web/styles/tournament-lobby-fonts.css";
import "@/web/styles/edition.css";
import "@/web/styles/tournament-room.css";
import "@/web/styles/tournament-lobby.css";
import "@/web/styles/editorial-public.css";
import "@/web/styles/editorial-account.css";
import type { Metadata } from "next";
import { ThemeLayout } from "@/web/components/layout/ThemeLayout";
import { ToastProvider } from "@/web/components/ui/Toast";
import { ThemeProvider } from "@/web/themes/ThemeProvider";

export const metadata: Metadata = {
  title: "王者演武堂",
  description: "王者荣耀内战分队系统",
  icons: { icon: "/icon.svg" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" data-theme="yanwu" suppressHydrationWarning>
      <body className="edition-site" suppressHydrationWarning>
        <ThemeProvider>
          <ToastProvider>
            <ThemeLayout>{children}</ThemeLayout>
          </ToastProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
