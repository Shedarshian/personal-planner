import argparse
import json
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parent


def validate_layout(layout):
    if layout["format"] != "time-planner-ui/v1":
        raise ValueError("Unsupported UI layout format")
    screen_ids = [screen["id"] for screen in layout["screens"]]
    files = [screen["image"] for screen in layout["screens"]]
    if len(set(screen_ids)) != len(screen_ids) or len(set(files)) != len(files):
        raise ValueError("Duplicate screen or image")
    for screen in layout["screens"]:
        if set(screen["views"]) != {"desktop", "mobile"}:
            raise ValueError(f"{screen['id']} requires two viewport layouts")
        if Path(screen["image"]).name != screen["image"]:
            raise ValueError("Image names cannot contain directories")
        for key, view in screen["views"].items():
            width, height = view["bounds"][2:]
            seen = set()

            def check(nodes):
                for node in nodes:
                    name = node["id"]
                    if name in seen:
                        raise ValueError(f"Duplicate component {screen['id']}/{key}/{name}")
                    seen.add(name)
                    if node["type"] == "component":
                        check(node["children"])
                    elif node["type"] == "rect":
                        x, y, w, h = node["bounds"]
                        if not (0 <= x <= x+w <= width and 0 <= y <= y+h <= height):
                            raise ValueError(f"Rectangle outside viewport: {screen['id']}/{key}/{name}")
                    elif node["type"] in {"text", "line", "polygon"}:
                        points = [node["position"]] if node["type"] == "text" else node["points"]
                        if any(not (0 <= x <= width and 0 <= y <= height) for x, y in points):
                            raise ValueError(f"Position outside viewport: {screen['id']}/{key}/{name}")
                    else:
                        raise ValueError(f"Unknown element type {node['type']}")

            check(view["layers"])


def render(layout, output, regular_font, bold_font):
    validate_layout(layout)
    output.mkdir(parents=True, exist_ok=True)
    figure_dir = output / "wireframes"
    figure_dir.mkdir(exist_ok=True)
    canvas = layout["canvas"]
    colors = layout["tokens"]["themes"][layout["tokens"]["defaultTheme"]]

    def color(value):
        return colors[value[1:]] if value and value.startswith("$") else value

    @lru_cache
    def font(size, weight):
        return ImageFont.truetype(bold_font if weight == 700 else regular_font, size)

    def draw_nodes(draw, nodes, left, top):
        for node in nodes:
            if node["type"] == "component":
                draw_nodes(draw, node["children"], left, top)
            elif node["type"] == "text":
                x, y = node["position"]
                draw.text((left+x, top+y), node["value"], fill=color(node["color"]),
                          font=font(node["size"], node["weight"]))
            elif node["type"] == "rect":
                x, y, width, height = node["bounds"]
                draw.rounded_rectangle((left+x, top+y, left+x+width, top+y+height),
                                       node["radius"], fill=color(node["fill"]),
                                       outline=color(node["stroke"]), width=node["strokeWidth"])
            elif node["type"] == "line":
                draw.line([(left+x, top+y) for x, y in node["points"]],
                          fill=color(node["color"]), width=node["strokeWidth"], joint="curve")
            elif node["type"] == "polygon":
                draw.polygon([(left+x, top+y) for x, y in node["points"]], fill=color(node["fill"]))

    overview = canvas["overview"]
    columns = overview["columns"]
    rows = (len(layout["screens"]) + columns - 1) // columns
    step_x, step_y = overview["step"]
    offset_x, offset_y = overview["offset"]
    index_image = Image.new("RGB", (columns*step_x, rows*step_y+12), color(canvas["background"]))
    paths = []
    for index, screen in enumerate(layout["screens"]):
        image = Image.new("RGB", tuple(canvas["size"]), color(canvas["background"]))
        draw = ImageDraw.Draw(image)
        for view in screen["views"].values():
            x, y, _, _ = view["bounds"]
            draw.text((x+1, 13), view["label"], font=font(25, 700), fill=color("$muted"))
            draw_nodes(draw, view["layers"], x, y)
        file = figure_dir / screen["image"]
        image.save(file, optimize=True)
        index_image.paste(image.resize(tuple(overview["tile"]), Image.Resampling.LANCZOS),
                          (offset_x+index%columns*step_x, offset_y+index//columns*step_y))
        paths.append(file)
    index_image.save(output / "ui-wireframes.png", optimize=True)
    return paths


if __name__ == "__main__":
    args = argparse.ArgumentParser(description="Render time-planner wireframes from ui-layout.json")
    args.add_argument("--layout", type=Path, default=ROOT / "ui-layout.json")
    args.add_argument("--output", type=Path, default=ROOT)
    args.add_argument("--font", default="C:/Windows/Fonts/msyh.ttc")
    args.add_argument("--bold-font", default="C:/Windows/Fonts/msyhbd.ttc")
    settings = args.parse_args()
    spec = json.loads(settings.layout.read_text(encoding="utf-8"))
    render(spec, settings.output, settings.font, settings.bold_font)
