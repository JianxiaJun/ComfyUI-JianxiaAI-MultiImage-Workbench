import importlib.util
import unittest
from pathlib import Path

MODULE_PATH = Path(__file__).with_name("nodes.py")


def load_nodes():
    spec = importlib.util.spec_from_file_location("jx_workbench_nodes", MODULE_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


nodes = load_nodes()


class SlotTests(unittest.TestCase):
    def test_invalid_json_is_eight_empty_slots(self):
        slots = nodes.parse_slots("{")
        self.assertEqual(len(slots), 8)
        self.assertTrue(all(slot["name"] == "" for slot in slots))

    def test_missing_slots_are_filled_and_extras_dropped(self):
        raw = '{"slots":[{"slot":3,"name":"c.png","ignored":true},{"slot":9,"name":"x.png"},{"slot":3,"name":"dup.png"}]}'
        slots = nodes.parse_slots(raw)
        self.assertEqual(slots[2]["name"], "c.png")
        self.assertTrue(slots[2]["ignored"])
        self.assertEqual(slots[0]["name"], "")
        self.assertEqual([slot["slot"] for slot in slots], list(range(1, 9)))

    def test_ignored_slot_keeps_neighbors(self):
        slots = nodes.empty_slots()
        slots[0]["name"] = "a.png"
        slots[1]["name"] = "b.png"
        slots[1]["ignored"] = True
        slots[2]["name"] = "c.png"
        active = nodes.active_slots(slots)
        self.assertEqual([slot["slot"] for slot in active], [1, 3])

    def test_template_matches_official_when_contiguous(self):
        official = " ".join(f"<image{i}>{nodes.VISION_BLOCK}" for i in range(1, 3))
        expected = nodes.T2I_TEMPLATE.replace("{}", official + "{}", 1)
        self.assertEqual(nodes.build_llama_template([1, 2]), expected)

    def test_template_keeps_gap_numbers(self):
        template = nodes.build_llama_template([1, 3])
        self.assertIn(f"<image1>{nodes.VISION_BLOCK} <image3>{nodes.VISION_BLOCK}", template)
        self.assertNotIn("<image2>", template)

    def test_square_canvas_is_1024(self):
        width, height = nodes.canvas_size("1:1 (Square)", 1.0, 32)
        self.assertEqual((width, height), (1024, 1024))
        self.assertEqual((height // 16, width // 16), (64, 64))

    def test_widescreen_matches_official_formula(self):
        import math

        total = 1.0 * 1024 * 1024
        scale = math.sqrt(total / (16 * 9))
        expected = (
            round(16 * scale / 32) * 32,
            round(9 * scale / 32) * 32,
        )
        self.assertEqual(nodes.canvas_size("16:9 (Widescreen)", 1.0, 32), expected)

    def test_reference_scale_does_not_set_canvas(self):
        canvas = nodes.canvas_size("1:1 (Square)", 1.0, 32)
        self.assertEqual(canvas, (1024, 1024))
        self.assertNotEqual(nodes.scaled_size(768, 1024, 1.0), canvas)

    def test_scaled_size_uses_megapixel_area(self):
        self.assertEqual(nodes.scaled_size(1024, 1024, 1.0), (1024, 1024))
        self.assertGreaterEqual(nodes.scaled_size(10, 10, 0.1)[0], 32)

    def test_legacy_resolution_migrates(self):
        self.assertEqual(nodes.migrate_legacy_resolution(1024), ("1:1 (Square)", 1.0, 32))
        self.assertEqual(nodes.migrate_legacy_resolution(0), ("1:1 (Square)", 1.0, 32))

    def test_writer_prompts_only_leave_size_unset(self):
        data = nodes.parse_writer_response('{"prompt":"a","negative_prompt":"b"}')
        self.assertEqual(set(data), {"prompt", "negative_prompt"})

    def test_writer_aspect_only(self):
        data = nodes.parse_writer_response(
            '{"prompt":"a","negative_prompt":"b","aspect_ratio":"16:9 (Widescreen)"}'
        )
        self.assertEqual(data["aspect_ratio"], "16:9 (Widescreen)")
        self.assertNotIn("megapixels", data)
        self.assertNotIn("multiple", data)

    def test_writer_accepts_short_aspect(self):
        data = nodes.parse_writer_response(
            '{"prompt":"a","negative_prompt":"b","aspect_ratio":"9:16"}'
        )
        self.assertEqual(data["aspect_ratio"], "9:16 (Portrait Widescreen)")
        dotted = nodes.parse_writer_response(
            '{"prompt":"a","negative_prompt":"b","aspect_ratio":"16.9"}'
        )
        self.assertEqual(dotted["aspect_ratio"], "16:9 (Widescreen)")

    def test_writer_rejects_bad_payloads(self):
        with self.assertRaises(ValueError):
            nodes.parse_writer_response('{"prompt":"a","negative_prompt":"b","aspect_ratio":"5:4"}')
        with self.assertRaises(ValueError):
            nodes.parse_writer_response('{"negative_prompt":"b"}')
        with self.assertRaises(ValueError):
            nodes.parse_writer_response("not json")

    def test_ignored_and_empty_slots_are_not_vision_targets(self):
        slots = nodes.empty_slots()
        slots[0]["name"] = "a.png"
        slots[1]["name"] = "b.png"
        slots[1]["ignored"] = True
        self.assertEqual([slot["slot"] for slot in nodes.active_slots(slots)], [1])


if __name__ == "__main__":
    unittest.main()
