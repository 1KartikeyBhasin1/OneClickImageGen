import type { Metadata } from "next";
import { Onest } from "next/font/google";
import "./globals.css";

// The plans page's face. Only exposed as a variable: the image studio keeps its own type.
const onest = Onest({ subsets: ["latin"], variable: "--font-onest", display: "swap" });

export const metadata: Metadata = {
  title: "Studio — monthly plans",
  description:
    "Read a brand document, write the ideas and the image prompts, draw the frames only when asked.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={onest.variable}>
      <body>{children}</body>
    </html>
  );
}
