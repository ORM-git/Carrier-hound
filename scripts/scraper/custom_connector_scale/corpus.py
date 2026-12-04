"""SYNTHETIC fixture corpus for the custom connector scale harness. Every site, page, company name and domain here is
made up (all hosts end in .example) and was authored for this harness; nothing was fetched or copied from a real site.

The families stand in for the shapes expected among the 14,016 custom_or_unknown companies. The family mix is an agent
guess, NOT a measured share of the population; the live run measures the real mix.

Each site: family, board, profile (None = no reviewed profile), pages {url: html}, robots (status, text), and `expect`,
hand-derived from the page text: the status and, per job, exactly the FIELD_KEYS values the page states.
"""

from __future__ import annotations

SYNTHETIC = True


def _profile(board: str, host: str, start: list[str], **kw) -> dict:
    p = {"contractVersion": "custom-connector-v1", "provider": "custom", "board": board,
         "note": "SYNTHETIC profile for the scale harness; not a real company site.",
         "company": {"name": board.replace("-", " ").title(), "slug": board, "canonical_domain": host.split(".", 1)[-1]},
         "origin": f"https://{host}", "startUrls": [f"https://{host}{p}" for p in start]}
    p.update(kw)
    return p


def _page(body: str, head: str = "") -> str:
    return f"<!doctype html><html><head><title>Careers</title>{head}</head><body>{body}</body></html>"


def _ld(obj: str) -> str:
    return f'<script type="application/ld+json">{obj}</script>'


HTML_LIST = {"item": "li.job", "fields": {"title": "a.title", "apply_url": "a.title@href", "location": "span.loc",
                                          "posted_at": "time@datetime"}}

SITES: list[dict] = [
    # ---- generic_html: a plain job list, fields read by declared selectors -------------------------------------------
    {"family": "generic_html", "board": "alder",
     "profile": _profile("alder", "www.alder.example", ["/careers"], strategies=["html"], html=HTML_LIST),
     "pages": {"https://www.alder.example/careers": _page(
         '<ul><li class="job"><a class="title" href="/careers/101">Backend Engineer</a><span class="loc">Pune, India</span>'
         '<time datetime="2026-11-20">20 Nov</time></li>'
         '<li class="job"><a class="title" href="/careers/102">Data Analyst</a><span class="loc">Remote</span></li></ul>')},
     "robots": (200, "User-agent: *\nDisallow: /admin\n"),
     "expect": {"status": "extracted", "jobs": [
         {"title": "Backend Engineer", "apply_url": "https://www.alder.example/careers/101", "location": "Pune, India",
          "posted_at": "2026-11-20", "source_job_id": "101"},
         {"title": "Data Analyst", "apply_url": "https://www.alder.example/careers/102", "location": "Remote", "source_job_id": "102"}]}},
    {"family": "generic_html", "board": "birch",
     "profile": _profile("birch", "birch.example", ["/jobs"], strategies=["html"], html=HTML_LIST),
     "pages": {"https://birch.example/jobs": _page(
         '<ul><li class="job"><a class="title" href="https://birch.example/jobs/sales-lead">Sales Lead</a></li>'
         '<li class="job"><span class="loc">Delhi</span></li></ul>')},  # second item: no title, no link -> dropped
     "robots": (404, ""),
     "expect": {"status": "extracted", "jobs": [
         {"title": "Sales Lead", "apply_url": "https://birch.example/jobs/sales-lead", "source_job_id": "sales-lead"}]}},
    {"family": "generic_html", "board": "cedar",
     "profile": _profile("cedar", "cedar.example", ["/careers"], strategies=["html"], html=HTML_LIST),
     "pages": {"https://cedar.example/careers": _page(
         '<table><tr class="job"><td><a class="title" href="/c/7">Designer</a></td></tr></table>')},  # selector mismatch
     "robots": (404, ""),
     "expect": {"status": "unsupported", "jobs": []}},

    # ---- jsonld: schema.org JobPosting blocks -------------------------------------------------------------------------
    {"family": "jsonld", "board": "dune",
     "profile": _profile("dune", "careers.dune.example", ["/open-roles"], strategies=["jsonld"]),
     "pages": {"https://careers.dune.example/open-roles": _page("<h1>Open roles</h1>", _ld(
         '{"@context":"https://schema.org","@type":"JobPosting","title":"Platform Engineer",'
         '"url":"https://careers.dune.example/open-roles/pe-1","datePosted":"2026-11-18",'
         '"identifier":{"@type":"PropertyValue","value":"PE-1"},'
         '"jobLocation":{"@type":"Place","address":{"addressLocality":"Berlin","addressCountry":"DE"}},'
         '"baseSalary":{"@type":"MonetaryAmount","currency":"EUR","value":{"minValue":70000,"maxValue":90000,"unitText":"YEAR"}}}'))},
     "robots": (200, "User-agent: *\nAllow: /\n"),
     "expect": {"status": "extracted", "jobs": [
         {"title": "Platform Engineer", "apply_url": "https://careers.dune.example/open-roles/pe-1", "posted_at": "2026-11-18",
          "location": "Berlin, DE", "source_job_id": "PE-1", "currency": "EUR", "salary_min": 70000.0, "salary_max": 90000.0,
          "salary_period": "YEAR"}]}},
    {"family": "jsonld", "board": "elm",
     "profile": _profile("elm", "elm.example", ["/careers"], strategies=["jsonld"]),
     "pages": {"https://elm.example/careers": _page("", _ld(
         '{"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"Elm"},'
         '{"@type":"JobPosting","title":"Support Agent","url":"/careers/sa","jobLocationType":"TELECOMMUTE"},'
         '{"@type":"JobPosting","title":"Office Manager","url":"/careers/om"}]}'))},
     "robots": (404, ""),
     "expect": {"status": "extracted", "jobs": [
         {"title": "Support Agent", "apply_url": "https://elm.example/careers/sa", "location": "Remote", "source_job_id": "sa"},
         {"title": "Office Manager", "apply_url": "https://elm.example/careers/om", "source_job_id": "om"}]}},
    {"family": "jsonld", "board": "fir",
     "profile": _profile("fir", "fir.example", ["/jobs"], strategies=["jsonld"]),
     "pages": {"https://fir.example/jobs": _page("", _ld('{"@type":"JobPosting","title":"Broken"') + _ld(
         '[{"@type":"JobPosting","title":"QA Engineer","url":"https://fir.example/jobs/qa"},'
         '{"@type":"JobPosting","url":"https://fir.example/jobs/untitled"}]'))},  # broken block skipped; untitled dropped
     "robots": (404, ""),
     "expect": {"status": "extracted", "jobs": [
         {"title": "QA Engineer", "apply_url": "https://fir.example/jobs/qa", "source_job_id": "qa"}]}},

    # ---- hosted_platform: a careers page that only embeds or links to a third-party job board ----------------------
    {"family": "hosted_platform", "board": "grove",
     "profile": _profile("grove", "grove.example", ["/careers"], strategies=["jsonld", "html"], html=HTML_LIST),
     "pages": {"https://grove.example/careers": _page(
         '<div id="job-widget" data-board="grove"></div>'
         '<script src="https://widget.jobboard.example/embed.js"></script>')},  # jobs render client-side: nothing in HTML
     "robots": (404, ""),
     "expect": {"status": "unsupported", "jobs": []}},
    {"family": "hosted_platform", "board": "heath",
     "profile": _profile("heath", "heath.example", ["/careers"], strategies=["html"],
                         html={"item": "div.posting", "fields": {"title": "h4", "apply_url": "a@href", "location": "span.where"}}),
     "pages": {"https://heath.example/careers": _page(
         '<div class="posting"><h4>Account Executive</h4><span class="where">London</span>'
         '<a href="https://boards.jobboard.example/heath/ae-9">Apply</a></div>')},  # apply link is off-site, as stated
     "robots": (404, ""),
     "expect": {"status": "extracted", "jobs": [
         {"title": "Account Executive", "apply_url": "https://boards.jobboard.example/heath/ae-9", "location": "London",
          "source_job_id": "ae-9"}]}},
    {"family": "hosted_platform", "board": "iris",
     "profile": _profile("iris", "jobs.iris.example", ["/"], strategies=["jsonld"]),
     "pages": {"https://jobs.iris.example/": _page('<iframe src="https://hosted.jobboard.example/iris"></iframe>')},
     "robots": (404, ""),
     "expect": {"status": "unsupported", "jobs": []}},

    # ---- wordpress: job-listing plugin markup, query-param pagination, a sitemap of job pages ------------------------
    {"family": "wordpress", "board": "juniper",
     "profile": _profile("juniper", "juniper.example", ["/jobs/"], strategies=["html"],
                         pagination={"kind": "query_param", "param": "paged", "maxPages": 2},
                         html={"item": "li.job_listing", "fields": {"title": "h3", "apply_url": "a@href", "location": "div.location",
                                                                     "posted_at": "time@datetime"}}),
     "pages": {"https://juniper.example/jobs/": _page(
         '<ul class="job_listings"><li class="job_listing"><a href="https://juniper.example/job/hr-generalist/">'
         '<h3>HR Generalist</h3><div class="location">Mumbai</div><time datetime="2026-11-25">1 week ago</time></a></li></ul>'),
         "https://juniper.example/jobs/?paged=2": _page(
         '<ul class="job_listings"><li class="job_listing"><a href="https://juniper.example/job/accountant/">'
         '<h3>Accountant</h3></a></li></ul>')},
     "robots": (200, "User-agent: *\nDisallow: /wp-admin/\nAllow: /wp-admin/admin-ajax.php\n"),
     "expect": {"status": "extracted", "jobs": [
         {"title": "HR Generalist", "apply_url": "https://juniper.example/job/hr-generalist/", "location": "Mumbai",
          "posted_at": "2026-11-25", "source_job_id": "hr-generalist"},
         {"title": "Accountant", "apply_url": "https://juniper.example/job/accountant/", "source_job_id": "accountant"}]}},
    {"family": "wordpress", "board": "kale",
     "profile": _profile("kale", "kale.example", ["/careers/"], strategies=["sitemap"],
                         sitemap={"url": "https://kale.example/job-sitemap.xml", "jobPathPrefixes": ["/job/"],
                                  "fields": {"title": "h1.entry-title", "location": "li.location", "description": "div.job_description"}}),
     "pages": {"https://kale.example/job-sitemap.xml":
               '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
               '<url><loc>https://kale.example/job/driver/</loc></url><url><loc>https://kale.example/job/chef/</loc></url>'
               '<url><loc>https://kale.example/about/</loc></url></urlset>',
               "https://kale.example/job/driver/": _page('<h1 class="entry-title">Driver</h1><ul><li class="location">Chennai</li></ul>'
                                                        '<div class="job_description">Drive the van.</div>'),
               "https://kale.example/job/chef/": _page('<h1 class="entry-title">Chef</h1>')},
     "robots": (200, "User-agent: *\nDisallow: /wp-admin/\n"),
     "expect": {"status": "extracted", "jobs": [
         {"title": "Driver", "location": "Chennai", "description": "Drive the van.", "apply_url": "https://kale.example/job/driver/",
          "source_job_id": "driver"},
         {"title": "Chef", "apply_url": "https://kale.example/job/chef/", "source_job_id": "chef"}]}},

    # ---- empty_broken: empty pages, broken markup, robots refusal, no reviewed profile --------------------------------
    {"family": "empty_broken", "board": "larch",
     "profile": _profile("larch", "larch.example", ["/careers"], strategies=["jsonld", "html"], html=HTML_LIST),
     "pages": {"https://larch.example/careers": ""},
     "robots": (404, ""),
     "expect": {"status": "unsupported", "jobs": []}},
    {"family": "empty_broken", "board": "maple",
     "profile": _profile("maple", "maple.example", ["/careers"], strategies=["jsonld", "html"], html=HTML_LIST),
     "pages": {"https://maple.example/careers": '<html><body><ul><li class="job"><a class="title" href="/careers/x1">Welder'
                                                '<li class="job"><a class="title">No link</a>'},  # unclosed tags
     "robots": (404, ""),
     # KNOWN LIMIT of #991 (reported, not patched): its parser does not auto-close <li>/<a> the way browsers do, so the
     # second item nests inside the first and its text joins the title. A browser would read "Welder" and drop "No link".
     "expect": {"status": "extracted", "knownLimit": "unclosed <li>/<a>: next item's text joins the title", "jobs": [
         {"title": "Welder No link", "apply_url": "https://maple.example/careers/x1", "source_job_id": "x1"}]}},
    {"family": "empty_broken", "board": "nettle",
     "profile": _profile("nettle", "nettle.example", ["/careers"], strategies=["html"], html=HTML_LIST),
     "pages": {"https://nettle.example/careers": _page('<ul><li class="job"><a class="title" href="/careers/1">Hidden</a></li></ul>')},
     "robots": (503, ""),  # robots unreachable -> disallow all: the page is never read
     "expect": {"status": "unsupported", "jobs": []}},
    {"family": "empty_broken", "board": "oak",
     "profile": None,  # no reviewed profile: never scraped
     "pages": {"https://oak.example/": _page('<a href="/careers">Careers</a>')},
     "robots": (404, ""),
     "expect": {"status": "unsupported", "jobs": []}},
]

FAMILIES = ("generic_html", "jsonld", "hosted_platform", "wordpress", "empty_broken")
