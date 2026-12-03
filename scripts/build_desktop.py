"""
Desktop Application Packaging Script for SmartPrint AI Studio
Builds the production React/Three.js frontend and packages the entire
application into a standalone Windows desktop executable using PyInstaller.
"""
import os
import sys
import argparse
import subprocess
import shutil
from pathlib import Path

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def build_frontend():
    print("[1/3] Building production React / Three.js bundle...")
    frontend_dir = os.path.join(ROOT_DIR, "frontend")
    dist_dir = os.path.join(frontend_dir, "dist")
    
    # Run npm run build
    res = subprocess.run("npm run build", cwd=frontend_dir, shell=True)
    if res.returncode != 0 or not os.path.exists(os.path.join(dist_dir, "index.html")):
        print("[FAIL] Frontend build failed!")
        return False

    print("      [OK] Frontend built cleanly to frontend/dist.")
    return True


def create_pyinstaller_spec(console: bool = False):
    print("[2/3] Generating PyInstaller spec file...")
    console_flag = "True" if console else "False"
    spec_content = f'''# -*- mode: python ; coding: utf-8 -*-
import os

block_cipher = None
root_dir = r"{ROOT_DIR}"

added_files = [
    (os.path.join(root_dir, "frontend", "dist"), "frontend/dist"),
    (os.path.join(root_dir, "assets", "models", "obico", "model-weights.onnx"), "assets/models/obico"),
    (os.path.join(root_dir, "assets", "branding"), "assets/branding"),
    (os.path.join(root_dir, "orca_runtime_v2.5.2") if os.path.isdir(os.path.join(root_dir, "orca_runtime_v2.5.2")) else os.path.join(root_dir, "orca_runtime"), "orca_runtime"),
    (os.path.join(root_dir, "docs", "orca-fork.md"), "docs"),
    (os.path.join(root_dir, "patches"), "patches"),
]

uploads_dir = os.path.join(root_dir, "uploads")
if os.path.isdir(uploads_dir):
    # Package sample models, never a user's imported projects or test uploads.
    for fname in ("3DBenchy.stl", "3D_Benchy_Calibration.stl", "OrcaCube_v2.stl",
                  "Voron_Design_Cube_v7.stl", "calicat.stl", "Stanford_Bunny.stl",
                  "OrcaToleranceTest.stl", "Orca_stringhell.stl", "Temperature_Tower_PLA.stl"):
        fpath = os.path.join(uploads_dir, fname)
        if os.path.isfile(fpath) and fname.lower().endswith(".stl"):
            added_files.append((fpath, "uploads"))

orca_images_dir = os.path.join(root_dir, ".vendor", "OrcaSlicer", "resources", "images")
if os.path.isdir(orca_images_dir):
    added_files.append((orca_images_dir, ".vendor/OrcaSlicer/resources/images"))

# The app's profile picker and bed textures must work without an installed Orca.
orca_profiles_dir = os.path.join(root_dir, ".vendor", "OrcaSlicer", "resources", "profiles")
if os.path.isdir(orca_profiles_dir):
    added_files.append((orca_profiles_dir, ".vendor/OrcaSlicer/resources/profiles"))

a = Analysis(
    [os.path.join(root_dir, "launcher", "app.py")],
    pathex=[root_dir],
    binaries=[],
    datas=added_files,
    hiddenimports=[
        "uvicorn",
        "uvicorn.logging",
        "uvicorn.loops",
        "uvicorn.loops.auto",
        "uvicorn.protocols",
        "uvicorn.protocols.http",
        "uvicorn.protocols.http.auto",
        "uvicorn.protocols.websockets",
        "uvicorn.protocols.websockets.auto",
        "uvicorn.lifespan",
        "uvicorn.lifespan.on",
        "fastapi",
        "starlette",
        "starlette.staticfiles",
        "onnxruntime",
        "cv2",
        "numpy",
        "serial",
        "serial.tools",
        "serial.tools.list_ports",
        "webview",
        "webview.platforms.winforms",
        "webview.platforms.edgechromium",
        "pydantic",
        "backend",
        "backend.config",
        "backend.config.app_settings",
        "backend.comm",
        "backend.comm.marlin_comm",
        "backend.comm.mock_printer",
        "backend.comm.protocol",
        "backend.ai",
        "backend.ai.detector",
        "backend.ai.supervisor",
        "backend.slicer",
        "backend.slicer.engine",
        "backend.slicer.advanced_slicer",
        "backend.slicer.profile_manager",
        "backend.slicer.orca_cli",
        "backend.slicer.gcode_parser",
        "backend.api",
        "backend.api.server",
    ],
    hookspath=[],
    hooksconfig={{}},
    runtime_hooks=[],
    excludes=[
        "tkinter",
        "matplotlib",
        "scipy",
        "torch",
        "tensorflow",
        "sklearn",
        "pandas",
        "h5py",
        "ml_dtypes",
        "IPython",
        "tensorboard",
        "pytest",
    ],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="SmartPrintStudio",
    icon=os.path.join(root_dir, "assets", "branding", "logo.ico"),
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console={console_flag},
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name="SmartPrintStudio",
)
'''
    spec_path = os.path.join(ROOT_DIR, "SmartPrintStudio.spec")
    with open(spec_path, "w", encoding="utf-8") as f:
        f.write(spec_content)
    print(f"      [OK] Spec written to {spec_path}")
    return spec_path


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="Build SmartPrint AI Studio standalone desktop bundle.")
    parser.add_argument(
        "--console",
        action="store_true",
        default=False,
        help="Enable Windows console window in the packaged executable (default: windowed/no-console).",
    )
    parser.add_argument(
        "--skip-frontend",
        action="store_true",
        default=False,
        help="Skip npm run build when frontend/dist/index.html already exists.",
    )
    parser.add_argument(
        "--distpath",
        type=Path,
        default=Path(ROOT_DIR) / "dist",
        help="Output directory for the desktop bundle (default: project dist directory).",
    )
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    dist_path = os.path.abspath(args.distpath)

    print("=" * 70)
    print(" SmartPrint AI Studio - Desktop Packaging Pipeline ")
    print("=" * 70)

    dist_index = os.path.join(ROOT_DIR, "frontend", "dist", "index.html")
    if args.skip_frontend and os.path.exists(dist_index):
        print("[1/3] Skipping frontend build (--skip-frontend; frontend/dist/index.html exists).")
    elif not build_frontend():
        sys.exit(1)

    spec_path = create_pyinstaller_spec(console=args.console)

    print("[3/3] Compiling standalone desktop bundle with PyInstaller...")
    res = subprocess.run([sys.executable, "-m", "PyInstaller", "--noconfirm", "--distpath", dist_path, spec_path], cwd=ROOT_DIR)
    if res.returncode == 0:
        dist_exe_dir = os.path.join(dist_path, "SmartPrintStudio")
        exe_file = os.path.join(dist_exe_dir, "SmartPrintStudio.exe")
        print("\n" + "=" * 70)
        print("[DESKTOP_BUILD_SUCCESS]")
        print(f"Standalone executable package created at: {dist_exe_dir}")
        print(f"Launch binary: {exe_file}")
        print("=" * 70)
        sys.exit(0)
    else:
        print("[FAIL] PyInstaller compilation failed!")
        sys.exit(1)


if __name__ == "__main__":
    main()
