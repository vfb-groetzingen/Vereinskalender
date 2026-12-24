"""Prueft CSS-Kaskade und wichtige Zustaende, ersetzt keinen Geraetetest."""
import re, unittest
from pathlib import Path
import tinycss2, cssselect2
from lxml import html
from test_annual_mobile_cascade import media_matches
ROOT = Path(__file__).resolve().parents[1]

def compute(width, height):
    matcher = cssselect2.Matcher(); order=0
    def collect(rules):
        nonlocal order
        for rule in rules:
            if rule.type == 'at-rule' and rule.lower_at_keyword == 'media' and rule.content is not None:
                if media_matches(rule.prelude, width, height): collect(tinycss2.parse_rule_list(rule.content, skip_whitespace=True, skip_comments=True))
            elif rule.type == 'qualified-rule':
                try: selectors=cssselect2.compile_selector_list(tinycss2.serialize(rule.prelude))
                except cssselect2.SelectorError: continue
                declarations=[x for x in tinycss2.parse_declaration_list(rule.content,skip_whitespace=True,skip_comments=True) if x.type=='declaration']
                for selector in selectors:
                    order+=1; matcher.add_selector(selector,(order,declarations))
    for sheet in ['style.css','mobile-input-optimization.css']:
        collect(tinycss2.parse_stylesheet((ROOT/'assets/css'/sheet).read_text(),skip_whitespace=True,skip_comments=True))
    doc=html.fromstring('''<html><body class="booking-plan-active"><div id="app">
      <header class="page-head plan-page-head"><div><h1>Titel</h1></div><div id="closed-actions" class="page-actions plan-actions mobile-disclosure"></div><div id="open-actions" class="page-actions plan-actions mobile-disclosure is-mobile-open"></div></header>
      <aside id="closed-filter" class="sidebar plan-filters mobile-disclosure"></aside><aside id="open-filter" class="sidebar plan-filters mobile-disclosure is-mobile-open"></aside>
      <section class="plan-main"><div id="plan-toolbar" class="toolbar"><div id="plan-nav" class="btn-group"></div><label class="date-pick"><input class="input"></label><p class="range-label"></p><div class="btn-group"></div></div><div class="week-board"><div id="week-row" class="week-resource-row"></div></div></section>
      <section class="hero annual-hero"><div></div><button id="annual-toggle" class="mobile-disclosure-toggle"></button><div id="annual-closed" class="annual-hero-actions mobile-disclosure"></div><div id="annual-open" class="annual-hero-actions mobile-disclosure is-mobile-open"></div></section>
      <section class="annual-section"><div class="annual-calendar-viewport"><div id="annual-month" class="annual-calendar"></div></div><div class="annual-calendar-viewport"><div id="annual-day" class="annual-calendar annual-range-calendar annual-day-range"></div></div></section>
      </div></body></html>''')
    result={}
    for node in cssselect2.ElementWrapper.from_html_root(doc).iter_subtree():
        name=node.etree_element.get('id')
        if not name: continue
        props={}
        for specificity, _, pseudo, payload in matcher.match(node):
            if pseudo: continue
            source, declarations=payload
            for decl in declarations:
                rank=(decl.important,specificity,source)
                if decl.lower_name not in props or rank>=props[decl.lower_name][0]: props[decl.lower_name]=(rank,tinycss2.serialize(decl.value).strip())
        result[name]={k:v[1] for k,v in props.items()}
    return result

class MobilePlanCascade(unittest.TestCase):
    def test_mobile_portrait_and_landscape(self):
        for w,h in [(320,568),(390,844),(844,390),(568,320)]:
            with self.subTest(width=w,height=h):
                c=compute(w,h)
                self.assertEqual(c['closed-actions']['display'],'none')
                self.assertNotEqual(c['open-actions'].get('display'),'none')
                self.assertEqual(c['closed-filter']['display'],'none')
                self.assertNotEqual(c['open-filter'].get('display'),'none')
                self.assertEqual(c['annual-closed']['display'],'none')
                self.assertEqual(c['annual-open']['display'],'flex')
                self.assertEqual(c['plan-toolbar']['display'],'grid')
                self.assertEqual(c['week-row']['min-width'],'680px')
                self.assertEqual(c['annual-month']['min-width'],'560px')
                self.assertNotEqual(c['annual-day'].get('min-width'),'560px')
    def test_desktop_controls_remain_visible(self):
        c=compute(1440,900)
        self.assertNotEqual(c['closed-actions'].get('display'),'none')
        self.assertNotEqual(c['closed-filter'].get('display'),'none')
        self.assertNotEqual(c['annual-closed'].get('display'),'none')
        self.assertEqual(c['annual-toggle']['display'],'none')
        self.assertNotEqual(c['week-row'].get('min-width'),'680px')

if __name__ == '__main__': unittest.main()
