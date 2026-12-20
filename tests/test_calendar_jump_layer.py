"""Visual stacking model; not a substitute for an iOS Safari hit-test."""
from pathlib import Path
import unittest
import fitz
import tinycss2
from weasyprint import HTML

CSS = (Path(__file__).resolve().parents[1] / 'assets/css/style.css').read_text(encoding='utf-8')


def base_rule(selector):
    for rule in tinycss2.parse_stylesheet(CSS, skip_comments=True, skip_whitespace=True):
        if rule.type == 'qualified-rule' and tinycss2.serialize(rule.prelude).strip() == selector:
            return {d.lower_name: tinycss2.serialize(d.value).strip() for d in tinycss2.parse_declaration_list(rule.content) if d.type == 'declaration'}
    raise AssertionError(f'CSS-Regel fehlt: {selector}')


def color_at_button(jump_style):
    html = f'''<style>@page{{size:320px 300px; margin:0}} html,body{{margin:0}}
      .grid{{height:100px}} .body{{position:relative;height:100px}}
      .extra{{height:150px;background:#ff0000}}
      .jump{{height:40px;background:#0000ff;{jump_style}}}</style>
      <div class="grid"><div class="body"><div class="extra"></div></div></div><div class="jump"></div>'''
    data = HTML(string=html).write_pdf()
    document = fitz.open(stream=data, filetype='pdf')
    pix = document[0].get_pixmap(matrix=fitz.Matrix(4/3, 4/3), alpha=False)
    i = 120 * pix.stride + 50 * pix.n
    return tuple(pix.samples[i:i+3])


class CalendarJumpLayerTests(unittest.TestCase):
    def test_calendar_button_sits_above_positioned_grid_in_model(self):
        self.assertEqual(base_rule('.tg-body')['position'], 'relative')
        jump = base_rule('.calendar-jump')
        self.assertEqual(jump['position'], 'relative')
        self.assertEqual(jump['z-index'], '2')
        self.assertEqual(color_at_button(''), (255, 0, 0))
        self.assertEqual(color_at_button(f"position:{jump['position']};z-index:{jump['z-index']};"), (0, 0, 255))


if __name__ == '__main__':
    unittest.main()
