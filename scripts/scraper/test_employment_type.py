import re
import unittest
from pathlib import Path

from scripts.scraper.fetchers import _EMPLOYMENT_SYNONYMS, build_normalized_job, map_employment_type

TS_MAPPER = Path(__file__).resolve().parents[2] / "src/lib/jobs/employmentTypeMap.ts"


def _job(**kw):
    seed = {"name": "Acme", "slug": "acme", "ats": "lever", "token": "acme"}
    return build_normalized_job(seed=seed, source="lever", source_type="lever", source_job_id="acme:1",
                                title=kw.pop("title", "Software Engineer"), location="Berlin, Germany",
                                apply_url="https://jobs.lever.co/acme/1", **kw)


class TestEmploymentType(unittest.TestCase):
    def test_synonyms_match_ts_mapper(self) -> None:
        block = re.search(r"const SYNONYMS[^{]*\{(.*?)\};", TS_MAPPER.read_text(encoding="utf-8"), re.S).group(1)
        ts = {k or k2: v for k, k2, v in re.findall(r'(?:"([^"]+)"|([\w-]+)):\s*"([^"]+)"', block)}
        self.assertEqual(ts, _EMPLOYMENT_SYNONYMS)

    def test_conservative_mapping(self) -> None:
        cases = {"Full-time": "full-time", "  Full   Time ": "full-time", "Permanent": "full-time",
                 "Part time": "part-time", "Contractor": "contract", "Intern": "internship",
                 "Full-time or Contract": "other", "Temporary": "other", "constructor": "other", "": "other", None: "other"}
        for raw, want in cases.items():
            self.assertEqual(map_employment_type(raw), want, raw)

    def test_structured_field_decides_when_the_title_states_no_type(self) -> None:
        self.assertEqual(_job(employment_type="Contract")["job_type"], "contract")
        self.assertEqual(_job(employment_type="Part time")["job_type"], "part-time")

    def test_a_title_that_says_intern_outranks_a_stated_type(self) -> None:
        # 1,242 active rows carried the wrong type on 12 Dec 2026 because the stated type won and the title was
        # never read: internship is a specialization sources routinely contradict, not a peer of full-time.
        self.assertEqual(_job(title="Software Intern", employment_type="Full time")["job_type"], "internship")
        self.assertEqual(_job(title="Data Science Internship - 6 months", employment_type="Full time")["job_type"], "internship")
        self.assertEqual(_job(title="Intern Validation Engineer", employment_type="Full-time or Contract")["job_type"], "internship")
        self.assertEqual(_job(title="Engineering Trainee", employment_type="Full time")["job_type"], "internship")

    def test_internal_and_international_are_not_interns(self) -> None:
        # The substring test marked 125 active rows internship on "Internal"/"International". Whole-word only.
        self.assertEqual(_job(title="Internal Audit Manager")["job_type"], "full-time")
        self.assertEqual(_job(title="International Sales Lead", employment_type="Full time")["job_type"], "full-time")
        self.assertEqual(_job(title="Director of Engineering Intern", employment_type="Full time")["job_type"], "full-time")

    def test_absent_field_keeps_legacy_fallback(self) -> None:
        self.assertEqual(_job()["job_type"], "full-time")
        self.assertEqual(_job(employment_type="  ")["job_type"], "full-time")
        self.assertEqual(_job(title="Data Intern")["job_type"], "internship")


if __name__ == "__main__":
    unittest.main()


class TestSingleFigureSalary(unittest.TestCase):
    """A single stated figure is both the floor and the ceiling, in the python path too."""

    def _salary(self, lo, hi):
        from scripts.scraper.fetchers import _greenhouse_salary
        item = {"pay_input_ranges": [{"min_cents": lo, "max_cents": hi, "currency_type": "EUR", "title": "Engineer", "blurb": "monthly"}]}
        return _greenhouse_salary(item)

    def test_a_single_figure_fills_both_bounds(self):
        # 126 active rows carried one side only on 12 Dec 2026 while the posting stated one figure, so a reader of
        # salary_min saw "no salary" on a posting that states one.
        self.assertEqual((self._salary(65000, None)["salary_min"], self._salary(65000, None)["salary_max"]), (650, 650))
        self.assertEqual((self._salary(None, 65000)["salary_min"], self._salary(None, 65000)["salary_max"]), (650, 650))

    def test_a_real_range_is_left_alone(self):
        row = self._salary(65000, 90000)
        self.assertEqual((row["salary_min"], row["salary_max"]), (650, 900))
