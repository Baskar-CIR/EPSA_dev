"""
Vector figures for the Distribution Interconnection Procedure: a swimlane process flow and a
review timeline chart. Only what is in the procedure data is drawn.
"""
import re
from typing import List, Optional

from reportlab.graphics.shapes import Circle, Drawing, Line, PolyLine, Polygon, Rect, String
from reportlab.lib.colors import HexColor, white
from reportlab.lib.utils import simpleSplit

WIDTH = 482.0
STEPS_PER_FIGURE = 10
_PER_ROW = 5
_LANES = (
    ("customer", "Customer / contractor"),
    ("both", "Customer & utility"),
    ("utility", "Utility"),
    ("authority", "Local authority / inspector"),
    (None, "Actor not stated"),
)
_BLUE, _DARK, _GREY, _INK = HexColor("#2DA9DE"), HexColor("#1B7E97"), HexColor("#6B6B6B"), HexColor("#222222")
_LANE_BG, _RULE = (HexColor("#F4F8FA"), white), HexColor("#D5DCE0")


def _actor(step: dict) -> Optional[str]:
    actor = step.get("actor")
    return actor if actor in {key for key, _ in _LANES} else None


def _text(drawing, x, y, lines, font, size, color=_INK, anchor="start", leading=None):
    leading = leading or size * 1.2
    for i, line in enumerate(lines):
        drawing.add(String(x, y - i * leading, line, fontName=font, fontSize=size, fillColor=color, textAnchor=anchor))


def _arrow(drawing, points):
    """Elbow connector through `points`, with a head at the last one."""
    drawing.add(PolyLine([c for p in points for c in p], strokeColor=_GREY, strokeWidth=0.8))
    (x0, y0), (x1, y1) = points[-2], points[-1]
    if x0 == x1:
        d = 1 if y1 > y0 else -1
        head = [x1, y1, x1 - 2.5, y1 - 5 * d, x1 + 2.5, y1 - 5 * d]
    else:
        d = 1 if x1 > x0 else -1
        head = [x1, y1, x1 - 5 * d, y1 - 2.5, x1 - 5 * d, y1 + 2.5]
    drawing.add(Polygon(head, fillColor=_GREY, strokeColor=_GREY, strokeWidth=0.2))


def process_flow_drawing(steps: List[dict], font: str, bold: str, start: int = 0) -> Drawing:
    """One swimlane figure of up to STEPS_PER_FIGURE steps, in rows of five."""
    label_w, gap, size = 82.0, 22.0, 7.0
    per_row = min(len(steps), _PER_ROW)
    slot = min((WIDTH - label_w) / per_row, 100.0)
    box_w = slot - 14
    rows = [steps[i:i + _PER_ROW] for i in range(0, len(steps), _PER_ROW)]
    lanes = [[lane for lane in _LANES if any(_actor(s) == lane[0] for s in row)] for row in rows]
    texts = [simpleSplit(str(s.get("step") or "Not stated"), font, size, box_w - 6) for s in steps]
    lane_h = max(54.0, 32 + max(map(len, texts)) * size * 1.2)
    footer = []
    if any(s.get("actor_inferred") for s in steps):
        footer = ["Dashed outline: who performs the step is inferred from the source, not stated."]

    height = sum(map(len, lanes)) * lane_h + (len(rows) - 1) * gap + len(footer) * 7.5 + 6
    drawing = Drawing(WIDTH, height)

    y = height
    boxes, row_bottoms = [], []
    for r, row in enumerate(rows):
        lane_mid = {}
        for i, (key, label) in enumerate(lanes[r]):
            drawing.add(Rect(0, y - lane_h, WIDTH, lane_h, fillColor=_LANE_BG[i % 2], strokeColor=None))
            drawing.add(Line(0, y - lane_h, WIDTH, y - lane_h, strokeColor=_RULE, strokeWidth=0.5))
            label_lines = simpleSplit(label, bold, 7.5, label_w - 8)
            _text(drawing, 3, y - lane_h / 2 + (len(label_lines) - 1) * 4.5 - 2.5, label_lines, bold, 7.5, _DARK)
            lane_mid[key] = y - lane_h / 2
            y -= lane_h
        row_bottoms.append(y)
        for c, step in enumerate(row):
            boxes.append((r, label_w + slot * c + slot / 2, lane_mid[_actor(step)]))
        y -= gap

    box_h = lane_h - 10
    for (r1, x1, y1), (r2, x2, y2) in zip(boxes, boxes[1:]):
        if r1 != r2:  # last step of a row to the first of the next, through the gap
            mid = row_bottoms[r1] - gap / 2
            _arrow(drawing, [(x1, y1 - box_h / 2), (x1, mid), (x2, mid), (x2, y2 + box_h / 2)])
        elif y1 == y2:
            _arrow(drawing, [(x1 + box_w / 2, y1), (x2 - box_w / 2, y2)])
        else:  # lane change inside a row
            xm = (x1 + x2) / 2
            _arrow(drawing, [(x1 + box_w / 2, y1), (xm, y1), (xm, y2), (x2 - box_w / 2, y2)])

    for i, (step, (_, x, y_mid)) in enumerate(zip(steps, boxes)):
        drawing.add(Rect(x - box_w / 2, y_mid - box_h / 2, box_w, box_h, rx=4, ry=4, fillColor=white,
                         strokeColor=_BLUE, strokeWidth=1,
                         strokeDashArray=[3, 2] if step.get("actor_inferred") else None))
        bx, by = x - box_w / 2 + 8, y_mid + box_h / 2 - 8
        drawing.add(Circle(bx, by, 6, fillColor=_DARK, strokeColor=None))
        _text(drawing, bx, by - 2.2, [str(start + i + 1)], bold, 6.5, white, anchor="middle")
        block = (len(texts[i]) - 1) * size * 1.2
        _text(drawing, x, y_mid + block / 2 - 8, texts[i], font, size, anchor="middle")

    _text(drawing, 0, (len(footer) - 1) * 7.5 + 2, footer, font, 6, _GREY, leading=7.5)
    return drawing


def review_days_number(value) -> Optional[float]:
    """First number in a review timeline, or None when it cannot be compared in days."""
    text = str(value or "")
    if re.search(r"week|month|year|hour", text, re.I):
        return None
    match = re.search(r"\d[\d,]*", text)
    return float(match.group().replace(",", "")) if match else None


def review_levels_drawing(levels: List[dict], font: str, bold: str) -> Optional[Drawing]:
    """Bar per review level with its timeline and fee. None when no level has a number of days."""
    days = [review_days_number(level.get("review_days")) for level in levels]
    if not any(days):
        return None
    size, label_right, bar_x, bar_w, days_x, fee_x = 7.0, 128.0, 134.0, 120.0, 266.0, 378.0
    rows = []
    for level in levels:
        name = str(level.get("level") or "Not stated")
        if level.get("size_limit"):
            name += f" ({level['size_limit']})"
        rows.append((
            simpleSplit(name, font, size, label_right),
            simpleSplit(str(level.get("review_days") or "Not stated"), font, size, fee_x - days_x - 8),
            simpleSplit(str(level.get("fee") or "Not stated"), font, size, WIDTH - fee_x),
        ))
    heights = [max(28.0, max(map(len, row)) * size * 1.2 + 10) for row in rows]

    height = 16 + sum(heights) + 14
    drawing = Drawing(WIDTH, height)
    y = height
    _text(drawing, days_x, y - 9, ["Review timeline"], bold, 8, _DARK)
    _text(drawing, fee_x, y - 9, ["Application fee"], bold, 8, _DARK)
    y -= 16
    axis_top = y
    for (name, timeline, fee), value, row_h in zip(rows, days, heights):
        mid = y - row_h / 2
        for x, lines, anchor in ((label_right, name, "end"), (days_x, timeline, "start"), (fee_x, fee, "start")):
            _text(drawing, x, mid + (len(lines) - 1) * size * 0.6 - 2.5, lines, font, size, anchor=anchor)
        if value:
            drawing.add(Rect(bar_x, mid - 7, bar_w * value / max(d for d in days if d), 14,
                             fillColor=_BLUE, strokeColor=None))
        y -= row_h
    drawing.add(Line(bar_x, axis_top, bar_x, y, strokeColor=_INK, strokeWidth=0.6))
    _text(drawing, bar_x, y - 9, ["Bar length: first stated number of days"], font, 6.5, _GREY)
    return drawing
