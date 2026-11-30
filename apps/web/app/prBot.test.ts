// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PR_BOT_SHOTS } from "./Landing";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const served = (file: string) => readFileSync(join(ROOT, "apps/web/public/_media", file));

/** A PNG's width and height, from its IHDR chunk. */
const size = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

describe("the landing's PR bot images (M16.1c)", () => {
  it.each(
    PR_BOT_SHOTS.flatMap((s) => ["", "-light"].map((t) => [`${s.name}${t}.png`, s] as const)),
  )("serves %s at the size the page reserves for it", (file, shot) => {
    expect(size(served(file))).toEqual({ width: shot.width, height: shot.height });
  });

  it.each(["pr-bot-comment.png", "pr-bot-comment-light.png"])(
    "serves %s as the README's screenshot, byte for byte",
    (file) => {
      expect(served(file).equals(readFileSync(join(ROOT, "docs/media", file)))).toBe(true);
    },
  );
});
