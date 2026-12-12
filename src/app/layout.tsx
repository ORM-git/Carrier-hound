import { Suspense } from "react";
import type { Metadata, Viewport } from "next";
import "@/styles/inter-local.css";
import "@/styles/tokens.css";
import "./globals.css";
import { ToastContainer } from "react-toastify";
import BackToTop from "@/components/BackToTop";
import PageViewTracker from "@/components/analytics/PageViewTracker";
import PostHogProvider from "@/components/analytics/PostHogProvider";
import WebVitalsTracker from "@/components/analytics/WebVitalsTracker";
import GlobalErrorReporter from "@/components/monitoring/GlobalErrorReporter";
import { ServiceWorkerRegistrar } from "@/components/pwa/ServiceWorkerRegistrar";
import BlockedAccountNotice from "@/components/auth/BlockedAccountNotice";
import CookieNotice from "@/components/CookieNotice";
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
  "Discover remote engineering, design, marketing, and data roles from verified employers.";

const ogImageUrl = "https://careermonke.com/og-careermonke.png";

export const metadata: Metadata = {
  title: siteTitle,
  description: siteDescription,
  metadataBase: new URL("https://careermonke.com"),
  alternates: {
    canonical: "/",
    types: {
      "application/rss+xml": "/feed.xml",
    },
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
  icons: {
    // Versioned URLs only: explicit unversioned icon links are cache-pinned by browsers
    // and would keep showing the pre-rebrand mark. /favicon.ico still exists for agents
    // that request it by convention, and the Next file-convention icon adds its own
    // content-hashed link.
    icon: [{ url: "/icon-v2.png", sizes: "512x512", type: "image/png" }],
    apple: [{ url: "/apple-touch-icon-v2.png", sizes: "180x180", type: "image/png" }],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const connectionHints = getConnectionHints();
  // Inlined at build time by next.config.mjs (see the note there). Empty on a build that carries no commit,
  // in which case the tag is simply absent rather than rendering an empty value.
  const buildCommit = (process.env.NEXT_PUBLIC_CM_COMMIT || "").trim();

  return (
    <html lang="en" className="cm-inter-font scroll-smooth">
      <head>
        {buildCommit ? <meta name="cm-commit" content={buildCommit} /> : null}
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
        <Suspense fallback={null}>
          <PageViewTracker />
        </Suspense>
        <Suspense fallback={null}>
          <PostHogProvider />
        </Suspense>
        <Suspense fallback={null}>
          <WebVitalsTracker />
        </Suspense>
        <GlobalErrorReporter />
        <BlockedAccountNotice />
        <CookieNotice />
        <ServiceWorkerRegistrar />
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


// Preview-probe marker: no runtime effect. Added to verify that the Cloudflare preview build
// reproduces the guest hydration console errors before any bisect is attempted.
