"""Check cascade conflicts against the earlier mobile stylesheet; not a browser test."""
from pathlib import Path
import re
import unittest
import cssselect2
import tinycss2
from lxml import html

ROOT = Path(__file__).resolve().parents[1]
MAIN_CSS = (ROOT / 'assets/css/style.css').read_text(encoding='utf-8')
LEGACY_CSS = (ROOT / 'tests/fixtures/legacy-mobile-input-optimization.css').read_text(encoding='utf-8')
MARKUP = '''<html><body class="combined-plan-active"><main><div id="app">
  <div class="cal-wrap" id="room"></div>
  <div class="combined-main"><div class="combined-calendar-wrap" id="combined"></div>
  <section class="combined-legend" id="legend"></section>
  <div class="toolbar combined-toolbar" id="toolbar"><div class="btn-group" id="navigation"></div></div>
  <div class="mobile-agenda-view" id="agenda"></div></div>
</div></main></body></html>'''


def active_media(prelude, width):
    text = tinycss2.serialize(prelude).lower()
    if 'print' in text or 'prefers-' in text:
        return False
    for value in re.findall(r'max-width\s*:\s*(\d+)px', text):
        if width > int(value):
            return False
    for value in re.findall(r'min-width\s*:\s*(\d+)px', text):
        if width < int(value):
            return False
    return True


def declarations_for(stylesheets, width, element_id, property_name):
    matcher = cssselect2.Matcher()
    order = 0

    def collect(rules):
        nonlocal order
        for rule in rules:
            if rule.type == 'at-rule' and rule.lower_at_keyword == 'media' and rule.content is not None:
                if active_media(rule.prelude, width):
                    collect(tinycss2.parse_rule_list(rule.content, skip_whitespace=True, skip_comments=True))
            elif rule.type == 'qualified-rule':
                order += 1
                try:
                    selectors = cssselect2.compile_selector_list(rule.prelude)
                except cssselect2.SelectorError:
                    continue
                declarations = tinycss2.parse_declaration_list(rule.content, skip_comments=True, skip_whitespace=True)
                for selector in selectors:
                    matcher.add_selector(selector, (order, declarations))

    for source in stylesheets:
        collect(tinycss2.parse_stylesheet(source, skip_whitespace=True, skip_comments=True))
    root = cssselect2.ElementWrapper.from_html_root(html.fromstring(MARKUP))
    target = next(item for item in root.iter_subtree() if item.etree_element.get('id') == element_id)
    results = []
    for specificity, _, _, payload in matcher.match(target):
        sheet_order, declarations = payload
        for index, decl in enumerate(declarations):
            if decl.type == 'declaration' and decl.lower_name == property_name:
                results.append(((decl.important, specificity, sheet_order, index), tinycss2.serialize(decl.value).strip()))
    return max(results)[1] if results else None


class MobileCascadeTests(unittest.TestCase):
    def test_calendar_visible_even_if_legacy_css_loads_last(self):
        for width in (320, 390, 640):
            for styles in ((MAIN_CSS, LEGACY_CSS), (LEGACY_CSS, MAIN_CSS)):
                with self.subTest(width=width, old_stylesheet_last=styles[-1] is LEGACY_CSS):
                    self.assertEqual(declarations_for(styles, width, 'combined', 'display'), 'block')
                    self.assertEqual(declarations_for(styles, width, 'room', 'display'), 'block')
                    self.assertEqual(declarations_for(styles, width, 'agenda', 'display'), 'none')
                    self.assertEqual(declarations_for(styles, width, 'toolbar', 'display'), 'grid')
                    self.assertEqual(declarations_for(styles, width, 'legend', 'display'), 'none')

    def test_legacy_stylesheet_is_a_real_regression_fixture(self):
        self.assertEqual(declarations_for((LEGACY_CSS,), 390, 'combined', 'display'), 'none')
        self.assertEqual(declarations_for((LEGACY_CSS,), 390, 'room', 'display'), 'none')

    def test_mobile_override_does_not_apply_to_desktop(self):
        self.assertNotEqual(declarations_for((MAIN_CSS, LEGACY_CSS), 1000, 'combined', 'display'), 'none')
        self.assertNotEqual(declarations_for((MAIN_CSS, LEGACY_CSS), 1000, 'legend', 'display'), 'none')


if __name__ == '__main__':
    unittest.main()
