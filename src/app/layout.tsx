import { Suspense } from "react";
import type { Metadata, Viewport } from "next";
import "@/styles/inter-local.css";
import "@/styles/tokens.css";
import "./globals.css";
import { ToastContainer } from "react-toastify";
import BackToTop from "@/components/BackToTop";
import PageViewTracker from "@/components/analytics/PageViewTracker";
import MetaPixel from "@/components/analytics/MetaPixel";
import PostHogProvider from "@/components/analytics/PostHogProvider";
import SignupFunnelCatchUp from "@/components/analytics/SignupFunnelCatchUp";
import SessionLossWatcher from "@/components/auth/SessionLossWatcher";
import WebVitalsTracker from "@/components/analytics/WebVitalsTracker";
import GlobalErrorReporter from "@/components/monitoring/GlobalErrorReporter";
import { ServiceWorkerRegistrar } from "@/components/pwa/ServiceWorkerRegistrar";
import { PriceFreshnessWatcher } from "@/components/build/PriceFreshnessWatcher";
import { StaleBuildWatcher } from "@/components/build/StaleBuildWatcher";
import BlockedAccountNotice from "@/components/auth/BlockedAccountNotice";
import CookieNotice from "@/components/CookieNotice";
import FlashMessage from "@/components/ui/FlashMessage";
import { getConnectionHints } from "@/lib/seo/structuredData";
import RouteFocusManager from "@/components/a11y/RouteFocusManager";
import JsonLd from "@/components/seo/JsonLd";


export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#2563EB",
};

const siteTitle = "Career Monke — Unindexed Jobs & Remote Career Discovery";
const siteDescription =
  "Discover remote engineering, design, marketing, and data roles from employers.";

const ogImageUrl = "https://careermonke.com/og-careermonke.png";

export const metadata: Metadata = {
  title: siteTitle,
  description: siteDescription,
  metadataBase: new URL("https://careermonke.com"),
  alternates: {
    canonical: "/",
  },
  openGraph: {
    title: siteTitle,
    description: siteDescription,
    url: "https://careermonke.com",
    siteName: "Career Monke",
    images: [
      {
        url: ogImageUrl,
        width: 1200,
        height: 630,
        alt: siteTitle,
      },
    ],
    locale: "en_US",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: siteTitle,
    description: siteDescription,
    images: [ogImageUrl],
  },
  robots: {
    index: true,
    follow: true,
  },
  manifest: "/manifest.webmanifest",
  // Icons come from the app-directory file conventions only: src/app/favicon.ico, src/app/icon.png and
  // src/app/apple-icon.png. Next emits their links (with content hashes where it can), so there is one icon story
  // instead of a hand-written set and a convention set disagreeing. Owner, 10 Dec: the octagon mark replaces the
  // previous artwork everywhere.
};
import EarlyErrorCatcher from "@/components/analytics/EarlyErrorCatcher";

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const connectionHints = getConnectionHints();
  return (
    <html lang="en" className="cm-inter-font scroll-smooth">
      <head>
        <EarlyErrorCatcher />
        <link rel="preload" href="/fonts/inter/inter-6.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        {connectionHints.map((origin) => (
          <link key={`preconnect-${origin}`} rel="preconnect" href={origin} />
        ))}
        {connectionHints.map((origin) => (
          <link key={`dns-prefetch-${origin}`} rel="dns-prefetch" href={origin} />
        ))}
        <JsonLd />
      </head>
      <body className="font-sans antialiased text-[#09090B] bg-white min-h-screen flex flex-col selection:bg-blue-100 selection:text-blue-900 overflow-x-hidden w-full max-w-full">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:px-4 focus:py-2 focus:bg-blue-600 focus:text-white focus:rounded focus:shadow-lg focus:outline-none"
        >
          Skip to main content
        </a>
        <RouteFocusManager />
        <noscript>
          <div
            style={{
              padding: "2rem 1.5rem",
              margin: "1rem",
              border: "1px solid #DBE3EF",
              borderRadius: "0.75rem",
              backgroundColor: "#EFF6FF",
              color: "#09090B",
              fontFamily: "system-ui, sans-serif",
              textAlign: "center",
            }}
          >
            <p style={{ fontWeight: 600, marginBottom: "0.5rem" }}>
              Career Monke needs JavaScript to run
            </p>
            <p style={{ margin: 0 }}>
              Please enable JavaScript in your browser to browse jobs and use
              your dashboard.
            </p>
          </div>
        </noscript>
        <div id="main-content" className="flex-1 flex flex-col">
          {children}
        </div>
        {/* Meta pixel (owner, 30 Dec 2026, option B): consent-gated. It loads only after the visitor
            accepts the cookie notice and sends nothing before that - no script, no PageView, no event -
            then counts the page they are on. No-op until NEXT_PUBLIC_META_PIXEL_ID is set.
            See src/lib/analytics/metaPixel.ts. */}
        <MetaPixel />
        <Suspense fallback={null}>
          <PageViewTracker />
        </Suspense>
        <Suspense fallback={null}>
          <PostHogProvider />
          <SignupFunnelCatchUp />
          <SessionLossWatcher />
        </Suspense>
        <Suspense fallback={null}>
          <WebVitalsTracker />
        </Suspense>
        <GlobalErrorReporter />
        <BlockedAccountNotice />
        <CookieNotice />
        <FlashMessage />
        <ServiceWorkerRegistrar />
        <StaleBuildWatcher />
        <PriceFreshnessWatcher />
        <BackToTop />
        <ToastContainer
          position="bottom-right"
          autoClose={3500}
          hideProgressBar={false}
          newestOnTop
          closeOnClick
          rtl={false}
          pauseOnFocusLoss
          draggable
          pauseOnHover
          theme="light"
        />
      </body>
    </html>
  );
}
