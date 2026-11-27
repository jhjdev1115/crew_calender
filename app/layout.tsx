import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "./globals.css";

// viewport-fit=cover 가 있어야 iOS 앱에서 env(safe-area-inset-*) 값이 채워진다
export const viewport: Viewport = {
  // shortcut: vinext의 ViewportHead가 viewportFit을 버려서 width 문자열에 끼워 넣는다. vinext가 viewportFit을 지원하면 viewportFit: "cover"로 바꾼다
  width: "device-width, viewport-fit=cover",
  initialScale: 1,
};

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const host =
    requestHeaders.get("x-forwarded-host") ??
    requestHeaders.get("host") ??
    "localhost:3000";
  const protocol =
    requestHeaders.get("x-forwarded-proto") ??
    (host.includes("localhost") ? "http" : "https");
  const origin = `${protocol}://${host}`;
  const title = "CrewSync — 서로의 일정을, 더 쉽게";
  const description =
    "승무원과 파트너가 일정을 안전하게 공유하고 같은 날짜 휴무를 확인하는 캘린더";

  return {
    title,
    description,
    manifest: "/manifest.webmanifest",
    icons: { icon: "/favicon.svg", apple: "/icon-192.png" },
    themeColor: "#f1f6fd",
    openGraph: {
      title,
      description,
      type: "website",
      url: origin,
      images: [
        {
          url: `${origin}/og.png`,
          width: 1731,
          height: 909,
          alt: "CrewSync 일정 공유 캘린더",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [`${origin}/og.png`],
    },
  };
}

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
