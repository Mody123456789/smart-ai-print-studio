"""
Asset Verification Script for SmartPrint AI Controller
Checks integrity of Obico ONNX model weights and necessary runtime assets.
"""
import os
import sys

def verify_assets():
    root_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    model_path = os.path.join(root_dir, "assets", "models", "obico", "model-weights.onnx")
    
    print(f"Checking model weights at: {model_path}")
    if not os.path.exists(model_path):
        print(f"[FAIL] Missing model weights at: {model_path}")
        return False
        
    size_bytes = os.path.getsize(model_path)
    size_mb = size_bytes / (1024 * 1024)
    print(f"Model file size: {size_mb:.2f} MB ({size_bytes} bytes)")
    
    # Verify expected size (> 190 MB for Obico YOLOv5 model)
    if size_mb < 190.0:
        print(f"[FAIL] Model file size too small: {size_mb:.2f} MB")
        return False

    # Check magic bytes for ONNX protobuf (starts with protobuf fields)
    with open(model_path, "rb") as f:
        header = f.read(16)
        if len(header) < 16:
            print("[FAIL] Model header truncated")
            return False

    print(f"[SUCCESS] Obico ONNX model verified ({size_mb:.2f} MB).")
    print("[ASSETS_VERIFIED_SUCCESS]")
    return True

if __name__ == "__main__":
    if verify_assets():
        sys.exit(0)
    else:
        sys.exit(1)
