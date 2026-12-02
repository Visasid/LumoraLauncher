"""Pack a full-size PNG into offline hero and carousel WebP files (Pillow)."""
import argparse
from pathlib import Path
from PIL import Image, ImageOps

parser = argparse.ArgumentParser()
parser.add_argument("game")
parser.add_argument("source", type=Path)
args = parser.parse_args()
out = Path(__file__).resolve().parents[1] / "public/art"
with Image.open(args.source) as original:
    image = original.convert("RGB")
    image.thumbnail((1920, 1080), Image.Resampling.LANCZOS)
    image.save(out / f"{args.game}.webp", quality=88, method=6)
    cover = ImageOps.fit(image, (400, 264), Image.Resampling.LANCZOS, centering=(0.76, 0.49))
    cover.save(out / f"{args.game}-cover.webp", quality=87, method=6)
