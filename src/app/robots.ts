import { MetadataRoute } from "next";


export default function robots(): MetadataRoute.Robots {

  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // Signed-in areas and the auth plumbing: nothing there is meant to be crawled, and each one
      // redirects a crawler to /login anyway.
      disallow: [
        // /jobs is gated for signed-out visitors (#2143, owner decision 13 Dec), so a crawler that is
        // allowed in is redirected to a login: inviting one in is worse than telling it to stay out.
        "/jobs",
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
