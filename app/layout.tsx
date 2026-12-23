import type { Metadata } from "next";
import { Onest, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

// The plans page's face. Only exposed as a variable: the image studio keeps its own type.
const onest = Onest({ subsets: ["latin"], variable: "--font-onest", display: "swap" });
// Prometrix's logo face, as prometrix.ai sets it (ExtraBold). Used only by the logo on the plans page.
const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["800"],
  variable: "--font-jakarta",
  display: "swap",
});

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
    <html lang="en" className={`${onest.variable} ${jakarta.variable}`}>
      <body>{children}</body>
    </html>
  );
}
