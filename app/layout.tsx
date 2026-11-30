import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Studio — campaign ideas from a document",
  description:
    "Read a brand document, write the ideas and the image prompts, draw the frames only when asked.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
