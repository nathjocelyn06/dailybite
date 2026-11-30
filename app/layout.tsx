import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "DailyBite",
  description: "Your food journal, fridge and wellness companion",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "DailyBite", statusBarStyle: "default" },
  // ?v=2 because a browser caches a favicon by url and will happily show the one it
  // fetched weeks ago; the query changes the url without moving the file.
  icons: { icon: "/icons/icon-192.png?v=2", apple: "/icons/icon-192.png?v=2" }
};

export const viewport: Viewport = {
  themeColor: "#FFF8F0",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover"
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
