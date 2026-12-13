import { MetadataRoute } from "next";


export default function robots(): MetadataRoute.Robots {

  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // Signed-in areas and the auth plumbing: nothing there is meant to be crawled, and each one
      // redirects a crawler to /login anyway.
      disallow: [
        "/onboarding",
        "/settings",
        "/tracker",
        "/profile",
        "/resume",
        "/applications",
        "/radar",
        "/admin",
        "/auth/",
        "/api/",
      ],
    },
    sitemap: "https://careermonke.com/sitemap.xml",
  };
}
