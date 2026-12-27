"""Fail fast when a required QA suite disappears from the public checkout."""
from pathlib import Path
import sys
root = Path(__file__).resolve().parents[1] / "prototypes"
checks = {
    "desktop-ai-worker/tests/albumLink.test.ts": ["12 picks from 516", "3 added / 2 removed", "two independent websites"],
    "desktop-ai-worker/tests/deliveryScope.test.ts": ["preview targets draft", "preserves original draft flags"],
    "desktop-ai-worker/tests/templateTrial.test.ts": ["reversible and preserve every crop"],
    "desktop-ai-worker/tests/classification.test.ts": ["batch review", "smart snapshot", "5000 synthetic"],
    "desktop-ai-worker/tests/gpuSetup.test.ts": ["automatic fallback"],
    "desktop-ai-worker/src-tauri/src/ai_setup/tests.rs": ["cuda_changes_only_the_torch_wheel", "complete_partial_reuse_and_corruption"],
    "desktop-ai-worker/src-tauri/src/ai_setup/http.rs": ["retry_only_transient_failures_and_honor_cancel"],
    "desktop-ai-worker/src-tauri/src/ai_worker/tests.rs": ["fallback_contract_only_for_automatic_device_errors"],
    "desktop-ai-worker/src-tauri/src/classification.rs": ["only_live_compatible_uncached_rows", "threshold_and_multilabel"],
    "private-publishing/tests/storage/test_jpeg_boundary.py": ["def test_"],
    "private-publishing/tests/storage/test_cancel_intent.py": ["def test_"],
}
def verify(required):
    for path, anchors in required.items():
        source = (root / path).read_text(encoding="utf-8")
        if not all(anchor in source for anchor in anchors):
            raise ValueError(f"Missing required coverage in {path}")
if __name__ == "__main__":
    verify(checks)
    if "--negative-test" in sys.argv:
        try:
            verify({next(iter(checks)): ["intentional missing coverage"]})
        except ValueError:
            pass
        else:
            raise RuntimeError("Missing suite was accepted")
    print("Required suites present")
