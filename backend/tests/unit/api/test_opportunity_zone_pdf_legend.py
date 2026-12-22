from io import BytesIO

from PIL import Image

from app.api.v1.endpoints.pdf.pdf_financial_incentives_processor import (
    FEDERAL_OPPORTUNITY_ZONE_LEGEND,
    STATE_OPPORTUNITY_ZONE_LEGEND,
    stamp_opportunity_zone_legend,
)


def _png(color):
    stream = BytesIO()
    Image.new("RGB", (640, 360), color).save(stream, format="PNG")
    stream.seek(0)
    return stream


def _has_color(image, color):
    return color in image.convert("RGB").getdata()


def test_federal_pdf_map_legend_uses_swapped_zone_colors():
    stamped = Image.open(stamp_opportunity_zone_legend(_png((20, 80, 40)), *FEDERAL_OPPORTUNITY_ZONE_LEGEND))

    assert _has_color(stamped, (109, 225, 210))
    assert not _has_color(stamped, (59, 130, 246))


def test_state_pdf_map_legend_uses_swapped_blue():
    stamped = Image.open(stamp_opportunity_zone_legend(_png((20, 80, 40)), *STATE_OPPORTUNITY_ZONE_LEGEND))

    assert _has_color(stamped, (59, 130, 246))
    assert not _has_color(stamped, (109, 225, 210))


def test_pdf_legend_is_not_stamped_twice():
    once = stamp_opportunity_zone_legend(_png((20, 80, 40)), *FEDERAL_OPPORTUNITY_ZONE_LEGEND)
    first = Image.open(BytesIO(once.getvalue()))
    twice = Image.open(stamp_opportunity_zone_legend(BytesIO(once.getvalue()), *FEDERAL_OPPORTUNITY_ZONE_LEGEND))

    assert list(twice.getdata()) == list(first.getdata())
