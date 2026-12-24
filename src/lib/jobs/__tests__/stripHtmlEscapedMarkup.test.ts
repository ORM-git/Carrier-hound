/**
 * Greenhouse escapes its HTML: the board API returns `&lt;div class=&quot;content-intro&quot;&gt;` rather than
 * `<div class="content-intro">`. stripHtml stripped literal tags first and decoded entities last, so on escaped
 * input it found nothing to strip and the decode then turned the escaped tags into visible markup in the stored
 * body. Six bodies in job_descriptions did exactly that (23 Dec 2026); four are pinned here from the live boards.
 *
 * The rule: the output of both helpers starts with the posting's prose, never with a tag, and a decoded script
 * block is stripped rather than printed.
 *
 * The fixtures are cut at 700 characters on purpose. A shorter slice ends inside a tag, and an unterminated tag is
 * text to any regex - a 260-character cut made this very test fail against a correct helper.
 */
import { describe, expect, it } from 'vitest';
import { cleanAndTruncateDescription, cleanDescriptionForExtraction, stripHtml } from '../../../../scripts/utils/sanitizer';

/** The opening of a live greenhouse `content` field, escaped exactly as the API returns it. */
const LIVE = {
  prolificacademicltd: "&lt;div class=&quot;flex max-w-full flex-col grow&quot;&gt;\n&lt;div class=&quot;min-h-8 text-message relative flex w-full flex-col items-end gap-2 text-start break-words whitespace-normal [.text-message+&amp;amp;]:mt-1&quot; data-message-author-role=&quot;assistant&quot; data-message-id=&quot;f299b106-f5ab-4bce-90c8-cf18e84f4803&quot; data-message-model-slug=&quot;gpt-5-2-thinking&quot;&gt;\n&lt;div class=&quot;flex w-full flex-col gap-1 empty:hidden first:pt-[1px]&quot;&gt;\n&lt;div class=&quot;markdown prose dark:prose-invert w-full break-words dark markdown-new-styling&quot;&gt;\n&lt;h2 style=&quot;text-align: center;&quot;&gt;Survey Participants - Spain&lt;/h2&gt;\n&lt;h3 style=&quot;text-al", // a chat widget
  supersod: "&lt;div class=&quot;content-intro&quot;&gt;&lt;p style=&quot;text-align: left;&quot;&gt;&lt;span style=&quot;font-family: arial, helvetica, sans-serif; font-size: 12pt;&quot;&gt;&lt;strong&gt;WHY JOIN SUPER-SOD?&lt;/strong&gt;&lt;/span&gt;&lt;/p&gt;\n&lt;div data-olk-copy-source=&quot;MessageBody&quot;&gt;\n&lt;p&gt;&lt;span data-contrast=&quot;none&quot;&gt;At Super-Sod, we\u2019ve been growing grass\u2014and growing careers\u2014since 1892. What began as a small general store has evolved into a trusted name in turfgrass and one of the largest suppliers of sod in the nation&lt;/span&gt;&lt;span data-contrast=&quot;auto&quot;&gt;. We encourage a collaborative culture and have been recognized as a Top Workpla", // content-intro wrapper
  crunchyroll: "&lt;div class=&quot;content-intro&quot;&gt;&lt;h2 data-pm-slice=&quot;1 1 []&quot;&gt;About Crunchyroll&lt;/h2&gt;\n&lt;p&gt;Founded by fans, Crunchyroll delivers the art and culture of anime to a passionate community. We super-serve over 100 million anime and manga fans across 200+ countries and territories, and help them connect with the stories and characters they crave. Whether that experience is online or in-person, streaming video, theatrical, games, merchandise, events and more, it\u2019s powered by the anime content we all love.&lt;/p&gt;\n&lt;p&gt;Join our team, and help us shape the future of anime!&lt;/p&gt;&lt;/div&gt;&lt;p&gt;\u30af\u30e9\u30f3\u30c1\u30ed\u30fc\u30eb\u306f\u3001\u7c73\u56fd\u306e\u30bd\u30cb\u30fc\u30fb\u30d4\u30af\u30c1\u30e3\u30fc\u30ba \u30a8\u30f3\u30bf\u30c6\u30a4\u30f3\u30e1\u30f3\u30c8\u3068\u3001\u65e5\u672c\u306e\u682a\u5f0f\u4f1a\u793e\u30bd\u30cb\u30fc\u30fb\u30df\u30e5\u30fc\u30b8\u30c3\u30af\u30a8\u30f3\u30bf\u30c6\u30a4\u30f3\u30e1\u30f3\u30c8", // content-intro + h2
  setsales: "&lt;p&gt;&lt;span style=&quot;font-weight: 400;&quot;&gt;Do you thrive in a fast-paced environment, where you gain a tremendous amount of responsibility? Do you want to be part of an exceptional entrepreneurial team with young, motivated and extremely driven people? And are you curious or passionate about people? If so, you might be our next Director of Talent Development.&lt;/span&gt;&lt;/p&gt;\n&lt;p&gt;&lt;strong&gt;About us&lt;/strong&gt;&lt;/p&gt;\n&lt;p&gt;&lt;span style=&quot;font-weight: 400;&quot;&gt;SetSales is Northern Europe\u2019s leading sales community and aims to connect and develop commercially-minded executives, decision makers in sales, and aspiring entrepreneurs. We are connecti", // p + span
};

describe('escaped markup in a provider payload', () => {
  it('decodes and strips instead of printing the escaped tags', () => {
    for (const [slug, raw] of Object.entries(LIVE)) {
      const body = cleanAndTruncateDescription(raw, 4000) || '';
      expect(body, `${slug} must not open with a tag`).not.toMatch(/^\s*</);
      expect(body.slice(0, 40), `${slug} must not carry a tag attribute into the body`).not.toContain('class="');
    }
  });

  it('does the same for the extraction body, which goes through the same helper', () => {
    for (const [slug, raw] of Object.entries(LIVE)) {
      const body = cleanDescriptionForExtraction(raw) || '';
      expect(body, `${slug} must not open with a tag`).not.toMatch(/^\s*</);
      expect(body.slice(0, 40), `${slug} must not carry a tag attribute into the body`).not.toContain('class="');
    }
  });

  it('strips a script block that arrives escaped, rather than decoding it into a live one', () => {
    const out = stripHtml('<p>&lt;script&gt;alert(1)&lt;/script&gt;Visible text</p>');
    expect(out).toBe('Visible text');
    expect(out).not.toContain('<');
    expect(out).not.toContain('&lt;');
  });
});
