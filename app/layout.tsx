import type { Metadata } from "next";
import localFont from "next/font/local";
import "@/app/globals.css";
import { CartProvider } from "./context/CartContext"; 
import { ModalProvider } from "./context/ModalContext"; 
import GlobalModal from "@/components/ui/GlobalModal";   
import { Toaster } from 'sonner';
import { Analytics } from "@vercel/analytics/next"
import { Headset } from "lucide-react"; 
import FloatingBuilderBtn from "@/components/FloatingBuilderBtn";
import DesktopWidgets from "@/components/DesktopWidgets";
import ChatWidget from "@/components/ChatWidget";

/**
 * Fonts are self-hosted from app/fonts rather than fetched from Google at
 * build time.
 *
 * next/font/google downloads the font CSS during the build, which puts
 * someone else's CDN on the critical path of every deploy — a transient
 * Google Fonts hiccup failed a production build outright ("An error occurred
 * in next/font: Cannot read properties of null"), with no bad code involved.
 * Local files remove that failure mode entirely, and also drop a third-party
 * request from page load.
 *
 * Both are variable fonts, so one file covers the whole weight range instead
 * of one request per weight. `weight: "100 900"` declares that range to the
 * browser; the Tailwind font-weight utilities then interpolate anywhere
 * inside it rather than snapping to the nearest shipped file.
 */
const saira = localFont({
  src: "./fonts/Saira-Variable.ttf",
  variable: "--font-saira",
  weight: "100 900",
  display: "swap",
  // Rendered in the fallback metrics until the real font loads, which stops
  // the layout shifting when it arrives.
  adjustFontFallback: "Arial",
});

const orbitron = localFont({
  src: "./fonts/Orbitron-Variable.ttf",
  variable: "--font-orbitron",
  weight: "400 900",
  display: "swap",
  adjustFontFallback: "Arial",
});

// --- SEO CONFIGURATION ---
export const metadata: Metadata = {
  metadataBase: new URL("https://www.rigbuilders.in"),

  // Reinforces "Rig Builders" as the site/app name for Google's site-name feature.
  applicationName: "Rig Builders",

  title: {
    default: "Rig Builders - Custom Gaming PCs & Workstations India",
    template: "%s | Rig Builders",
  },
  description: "India's premium custom PC builder. We commission high-performance Gaming PCs, Workstations, and Creator Rigs with pan-India insured delivery.",

  keywords: ["Custom PC India", "Gaming PC Build", "Workstation PC", "Rig Builders", "Liquid Cooled PC"],

  // NOTE: Do NOT set alternates.canonical here. In the App Router, a canonical
  // set on the root layout is inherited by every page that doesn't override it,
  // so a static "/" would tell Google that /cart, /products, etc. are all the
  // homepage. The homepage's own canonical lives in app/page.tsx; other routes
  // set their own (see blog/[slug], products/[category]) or let Google
  // self-canonicalize to the crawled URL.

  // 2. UNIFIED ICON CONFIGURATION (Best for Google Search)
  // Assumes you place a solid square 'icon.png' (e.g. 192x192px) in your public folder
  icons: {
    icon: '/icon.png',
    shortcut: '/icon.png',
    apple: '/icon.png',
  },

  openGraph: {
    // Keep og:title consistent with the <title> so brand signals don't conflict.
    title: "Rig Builders - Custom Gaming PCs & Workstations India",
    description: "Premium Custom PCs built for performance.",
    type: "website",
    locale: "en_IN",
    url: "https://www.rigbuilders.in",
    siteName: "Rig Builders", // Strongly hints the name to Google
    images: [
      {
        url: "/opengraph-image.png", 
        width: 1200,
        height: 630,
        alt: "Rig Builders Custom PCs",
      },
    ],
  },
  
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-video-preview": -1,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  
  // JSON-LD SCHEMA (Brand Identity & Site Name for Google)
  // A single connected @graph — WebSite is explicitly published by the
  // Organization entity (@id linked). This is the pattern Google reads with the
  // highest confidence when deciding the site name shown in Search.
  const siteUrl = "https://www.rigbuilders.in";
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${siteUrl}/#organization`,
        "name": "Rig Builders",
        "url": siteUrl,
        "logo": {
          "@type": "ImageObject",
          "url": `${siteUrl}/icon.png`,
          "width": 512,
          "height": 512,
        },
        "sameAs": [
          "https://www.instagram.com/rig_builders/",
          "https://www.youtube.com/@RIGBUILDERS",
        ],
        "contactPoint": {
          "@type": "ContactPoint",
          "telephone": "+91-7707801014",
          "contactType": "customer service",
          "areaServed": "IN",
          "availableLanguage": "en",
        },
        "address": {
          "@type": "PostalAddress",
          "streetAddress": "MCB Z2 12267, Sahibzada Jujhar Singh Nagar",
          "addressLocality": "Bathinda",
          "addressRegion": "Punjab",
          "postalCode": "151001",
          "addressCountry": "IN",
        },
      },
      {
        "@type": "WebSite",
        "@id": `${siteUrl}/#website`,
        "name": "Rig Builders",
        "alternateName": ["RigBuilders", "Rig Builders India"],
        "url": siteUrl,
        "publisher": { "@id": `${siteUrl}/#organization` },
        "potentialAction": {
          "@type": "SearchAction",
          "target": {
            "@type": "EntryPoint",
            "urlTemplate": `${siteUrl}/products?search={search_term_string}`,
          },
          "query-input": "required name=search_term_string",
        },
      },
    ],
  };

  return (
    <html lang="en" suppressHydrationWarning={true}>
      <body
        suppressHydrationWarning={true}
        className={`${saira.variable} ${orbitron.variable} font-saira antialiased bg-brand-black text-brand-silver`}
      >
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />

        <ModalProvider>
          <CartProvider>
            <GlobalModal />

            {/* Live chat widget wraps the page — on desktop, opening it
                squeezes {children} into the remaining width rather than
                floating on top; self-hides on /admin (see ChatWidget.tsx)

                ChatWidget's own wrapper carries the
                [container-type]/[container-name:rb-page] that Navbar.tsx's
                responsive layout (cq-* classes in globals.css) measures
                itself against — see docs/CHATBOT_TOGGLE.md before touching
                this again. */}
            <ChatWidget>{children}</ChatWidget>

            {/* Floating Build Now / Consult an Expert widgets share the same
                bottom-right spot as the chat launcher above — kept mounted
                but WIDGETS_ENABLED=false in DesktopWidgets.tsx turns them
                off now that chat is back on. See docs/CHATBOT_TOGGLE.md. */}
            <div className="hidden md:block">
                <DesktopWidgets />
            </div>

          </CartProvider>
        </ModalProvider>
        
        <Toaster 
          position="top-center" 
          theme="dark" 
          richColors 
          closeButton
        />
        
        <Analytics />
      </body>
    </html>
  );
}