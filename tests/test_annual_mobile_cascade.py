"""Small CSS cascade test, using both stylesheets in the deployed order.

This evaluates matched display/overflow declarations; it is not a browser or layout test.
"""
import re
import unittest
from pathlib import Path
import tinycss2
import cssselect2
from lxml import html

ROOT = Path(__file__).resolve().parents[1]

def media_matches(prelude, width, height):
    text = tinycss2.serialize(prelude).lower()
    for branch in text.split(','):
        if 'print' in branch or ('landscape' in branch and width <= height) or ('portrait' in branch and height <= width):
            continue
        if any(width > int(x) for x in re.findall(r'max-width\s*:\s*(\d+)px', branch)):
            continue
        if any(width < int(x) for x in re.findall(r'min-width\s*:\s*(\d+)px', branch)):
            continue
        if any(height > int(x) for x in re.findall(r'max-height\s*:\s*(\d+)px', branch)):
            continue
        if any(height < int(x) for x in re.findall(r'min-height\s*:\s*(\d+)px', branch)):
            continue
        return True
    return False

def cascade(width, height):
    # The local comparison index is aligned with the published index.
    index = (ROOT / 'index.html').read_text()
    sheets = re.findall(r'href="(assets/css/(?:style|mobile-input-optimization)\.css)"', index)
    assert sheets == ['assets/css/style.css', 'assets/css/mobile-input-optimization.css']
    matcher = cssselect2.Matcher()
    order = 0
    def collect(rules):
        nonlocal order
        for rule in rules:
            if rule.type == 'at-rule' and rule.lower_at_keyword == 'media' and rule.content is not None:
                if media_matches(rule.prelude, width, height):
                    collect(tinycss2.parse_rule_list(rule.content, skip_comments=True, skip_whitespace=True))
            elif rule.type == 'qualified-rule':
                try:
                    selectors = cssselect2.compile_selector_list(tinycss2.serialize(rule.prelude))
                except cssselect2.SelectorError:
                    continue
                declarations = [d for d in tinycss2.parse_declaration_list(rule.content, skip_comments=True, skip_whitespace=True) if d.type == 'declaration']
                for selector in selectors:
                    order += 1
                    matcher.add_selector(selector, (order, declarations))
    for sheet in sheets:
        collect(tinycss2.parse_stylesheet((ROOT / sheet).read_text(), skip_comments=True, skip_whitespace=True))
    doc = html.fromstring('''<html><body class="booking-plan-active combined-plan-active"><div id="app">
      <section class="annual-section"><p class="hint" id="hint"></p><div id="annual" class="annual-calendar"></div></section>
      <div class="plan-main"><div id="week" class="week-board"></div><div id="time" class="timeline"></div>
      <div id="month" class="mg plan-month-grid"><div id="planhead" class="mg-head"></div></div></div>
      <div class="combined-main"><div id="combined" class="mg plan-month-grid"><div class="mg-grid"></div></div>
      <div id="combinedtime" class="combined-calendar-wrap"></div></div><div id="room" class="cal-wrap"></div>
      </div><dialog id="annual-event-dialog" class="dialog dialog-wide"><div class="dialog-inner"><div id="dialogbody" class="dialog-body"></div></div></dialog></body></html>''')
    root = cssselect2.ElementWrapper.from_html_root(doc)
    result = {}
    for node in root.iter_subtree():
        name = node.etree_element.get('id')
        if not name:
            continue
        props = {}
        for specificity, _, pseudo, payload in matcher.match(node):
            if pseudo:
                continue
            source_order, declarations = payload
            for d in declarations:
                rank = (d.important, specificity, source_order)
                if d.lower_name not in props or rank >= props[d.lower_name][0]:
                    props[d.lower_name] = (rank, tinycss2.serialize(d.value).strip())
        result[name] = {k: v[1] for k, v in props.items()}
    return result

class MobileCascade(unittest.TestCase):
    def test_mobile_portrait_and_landscape(self):
        for w, h in ((320, 568), (390, 844), (844, 390), (568, 320)):
            with self.subTest(viewport=(w, h)):
                c = cascade(w, h)
                self.assertEqual(c['annual']['display'], 'grid')
                for item in ('week', 'time', 'month', 'room', 'combinedtime'):
                    self.assertEqual(c[item]['display'], 'block', item)
                self.assertEqual(c['month']['min-width'], '0')
                self.assertEqual(c['month']['overflow-x'], 'auto')
                self.assertEqual(c['combined']['overflow-x'], 'auto')
                self.assertEqual(c['planhead']['min-width'], '640px')
                self.assertEqual(c['hint']['display'], 'block')
    def test_landscape_dialog_scroll(self):
        c = cascade(844, 390)
        self.assertEqual(c['dialogbody']['overflow-y'], 'auto')
        self.assertEqual(c['dialogbody']['min-height'], '0')
    def test_desktop_not_affected_by_mobile_rules(self):
        c = cascade(1440, 900)
        self.assertEqual(c['annual']['display'], 'grid')
        self.assertEqual(c['month']['min-width'], '640px')

if __name__ == '__main__':
    unittest.main()
