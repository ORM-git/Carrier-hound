"""The legacy role category must not default to engineering.

`assign_legacy_category` is defined twice in scripts/scraper/enrichment.py: an earlier copy that is shadowed by the
later one, which is the binding Python actually calls. Only the live copy is tested here, and one test asserts the
live copy carries no engineering default so a future edit to the dead copy cannot be mistaken for a fix.

Before this, a title that named no function - "Operations Associate", "Program Coordinator" - came out as
"engineering", which stamped non-engineering postings with an engineering category on every ingest run. The 8 Dec
decision was "5 new categories + Other, engineering default removed"; the TS twin
(src/lib/onboarding/roleCategories.ts) already applies the rule with no default.
"""
import inspect

import pytest

from scripts.scraper import enrichment
from scripts.scraper.enrichment import assign_legacy_category, assign_role_category

# Every slug the frontend filter pills accept (src/data/categories.ts + src/lib/jobs/jobFunctions.ts).
LEGACY_SLUGS = {
    "ai",
    "data",
    "design",
    "devops",
    "engineering",
    "finance",
    "hr",
    "marketing",
    "other",
    "product",
    "qa-testing",
    "sales",
}

NO_FUNCTION_TITLES = [
    "Operations Associate",
    "Program Coordinator",
    "Associate",
    "Warehouse Associate",
    "Customer Support Specialist",
    "Registered Nurse",
]


@pytest.mark.parametrize("title", NO_FUNCTION_TITLES)
def test_title_naming_no_function_is_not_engineering(title):
    """A posting that names no function must not be claimed as engineering."""
    role_category = assign_role_category(title)
    assert role_category == "OTHER", f"{title!r} should classify as OTHER, got {role_category!r}"
    assert assign_legacy_category(title, role_category) == "other"


@pytest.mark.parametrize("title", ["Senior Software Engineer", "Backend Developer", "Staff Software Engineer"])
def test_engineering_titles_still_land_in_engineering(title):
    """The default going away must not move real engineering postings."""
    assert assign_legacy_category(title, assign_role_category(title)) == "engineering"


@pytest.mark.parametrize(
    "title, expected",
    [
        ("Account Executive", "sales"),
        ("Product Marketing Manager", "marketing"),
        ("Technical Recruiter", "hr"),
        ("Data Engineer", "data"),
    ],
)
def test_named_functions_are_unchanged(title, expected):
    assert assign_legacy_category(title, assign_role_category(title)) == expected


@pytest.mark.parametrize(
    "title",
    ["Product Designer", "Graphic Designer", "Content Designer", "Senior Designer", "Designers", "Design Lead"],
)
def test_designer_titles_are_design(title):
    """The agent noun is how design postings are titled, and `\\bdesign\\b` does not match "Designer"."""
    assert assign_legacy_category(title, assign_role_category(title)) == "design"


@pytest.mark.parametrize("title", ["Designated Driver", "Designated hitter"])
def test_design_word_prefix_is_not_design(title):
    """Widening to the agent noun must not turn into a prefix match that claims "Designated"."""
    assert assign_legacy_category(title, assign_role_category(title)) == "other"


@pytest.mark.parametrize(
    "title, expected",
    [
        ("Financial Analyst", "finance"),
        ("Financial Planning Manager", "finance"),
        ("Salesperson", "sales"),
        ("Seller", "sales"),
        ("SDR", "sales"),
        ("Product Owner", "product"),
        ("Product Management", "product"),
        ("Head of Product", "product"),
        ("Marketer", "marketing"),
        ("HRBP", "hr"),
    ],
)
def test_title_forms_that_were_falling_through(title, expected):
    """Each of these named a function and landed `other` before the checks listed the form it uses."""
    assert assign_legacy_category(title, assign_role_category(title)) == expected


def test_head_of_product_is_product():
    assert assign_legacy_category("Head of Product", assign_role_category("Head of Product")) == "product"


def test_sdr_engineer_is_a_known_false_positive():
    """SDR is software-defined radio here, and this is a deliberate trade, not an oversight.

    In this corpus SDR as sales development rep outnumbers software-defined radio many times over, and dropping
    the token to protect one rare engineering title would put back the most common sales title the check missed.
    The test names the wrong answer so the next reader sees a decision rather than a bug.
    """
    assert assign_legacy_category("SDR Engineer", assign_role_category("SDR Engineer")) == "sales"


def test_financial_aid_advisor_is_not_finance():
    """A student-services role that matches on the word "financial"; it lands `other`, which is the honest answer.

    This is why the finance check reads `financial(?!\\s+aid)` - a narrow exception, not an education check.
    """
    assert assign_legacy_category("Financial Aid Advisor", assign_role_category("Financial Aid Advisor")) == "other"


@pytest.mark.parametrize(
    "title, must_not_be",
    [
        ("Telemarketer", "marketing"),
        ("Reseller Onboarding", "sales"),
    ],
)
def test_agent_nouns_do_not_match_inside_a_longer_word(title, must_not_be):
    """`\\bmarketer\\b` must not claim "Telemarketer", and `\\bseller\\b` must not claim "Reseller"."""
    assert assign_legacy_category(title, assign_role_category(title)) != must_not_be


@pytest.mark.parametrize(
    "title, expected",
    [
        ("Controller", "other"),
        ("Account Manager", "other"),
        ("Tester", "other"),
        ("Penetration Tester", "other"),
    ],
)
def test_deliberate_omissions_stay_other(title, expected):
    """Left out on purpose (see the comment in enrichment.py): a wrong claim is worse than "other"."""
    assert assign_legacy_category(title, assign_role_category(title)) == expected


def test_live_mapper_ends_in_other_not_engineering():
    """Guard the binding that actually runs, not the shadowed copy.

    inspect resolves the name to the definition bound last, which is the one the ingest calls. If someone edits the
    dead copy at the top of the module, this test still fails - which is the point.

    The invariant is about the LAST statement, not about the word engineering: an SDE row is engineering on purpose,
    but nothing may fall through to engineering by default.
    """
    lines = [line.strip() for line in inspect.getsource(enrichment.assign_legacy_category).splitlines() if line.strip()]
    assert lines[-1] == 'return "other"', lines[-1]


def test_unmatched_role_category_does_not_become_engineering():
    """A role category this mapper does not know must not be read as engineering."""
    assert assign_legacy_category("Operations Associate", "OTHER") == "other"
    assert assign_legacy_category(None, "OTHER") == "other"


@pytest.mark.parametrize("title", NO_FUNCTION_TITLES + ["Senior Software Engineer", "Data Engineer", "UX Designer"])
def test_every_result_is_a_real_legacy_slug(title):
    """No caller should ever receive a slug the filter pills do not know."""
    assert assign_legacy_category(title, assign_role_category(title)) in LEGACY_SLUGS
